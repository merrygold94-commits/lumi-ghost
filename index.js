export function setup(ctx) {
  if (typeof window.__spindleGhostCleanup === "function") {
    try {
      window.__spindleGhostCleanup();
    } catch (_) {}
  }

  const GHOST_CFG_KEY = "spindle_ghost_mode_cfg_v1";
  const GHOST_HIST_PREFIX = "spindle_ghost_hist_v1_";
  const GHOST_NOTE_PREFIX = "spindle_ghost_note_v1_";
  const GHOST_PERSONA_CACHE_KEY = "spindle_ghost_persona_cache_v1";

  const DEFAULT_CFG = {
    model: "google/gemma-4-26b-a4b-it",
    customApiKey: ""
  };

  let isGhostActive = false;
  let activeRoomKey = "";
  let ghostHistory = [];
  let isRequesting = false;
  let lastInterceptAt = 0;
  let lastToggleAt = 0;
  let settleTimers = [];

  function loadCfg() {
    try {
      const raw = JSON.parse(localStorage.getItem(GHOST_CFG_KEY) || "null");
      const merged = { ...DEFAULT_CFG, ...(raw || {}) };
      if (merged.model === "google/gemma-3-27b-it:free") {
        merged.model = "google/gemma-4-26b-a4b-it";
      }
      return merged;
    } catch (_) {
      return { ...DEFAULT_CFG };
    }
  }

  function saveCfg(cfg) {
    try {
      localStorage.setItem(GHOST_CFG_KEY, JSON.stringify(cfg));
    } catch (_) {}
  }

  function getRoomNoteKey(roomKey) {
    return (roomKey || getCurrentRoomKey()).replace(GHOST_HIST_PREFIX, GHOST_NOTE_PREFIX);
  }

  function loadRoomNote(roomKey) {
    try {
      return localStorage.getItem(getRoomNoteKey(roomKey)) || "";
    } catch (_) {
      return "";
    }
  }

  function saveRoomNote(roomKey, noteText) {
    try {
      localStorage.setItem(getRoomNoteKey(roomKey), (noteText || "").trim());
    } catch (_) {}
  }

  function loadPersonaCache() {
    try {
      const raw = JSON.parse(localStorage.getItem(GHOST_PERSONA_CACHE_KEY) || "{}");
      return raw && typeof raw === "object" ? raw : {};
    } catch (_) {
      return {};
    }
  }

  function savePersonaToCache(personaId, text) {
    if (!personaId || !text || text.length < 2) return;
    try {
      const cache = loadPersonaCache();
      cache[personaId] = text.slice(0, 4500);
      localStorage.setItem(GHOST_PERSONA_CACHE_KEY, JSON.stringify(cache));
    } catch (_) {}
  }

  function findOpenRouterApiKey() {
    const cfg = loadCfg();
    if (cfg.customApiKey && cfg.customApiKey.trim().startsWith("sk-or-")) {
      return cfg.customApiKey.trim();
    }

    const searchStorages = [localStorage, sessionStorage];
    for (const store of searchStorages) {
      try {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i);
          if (!k || k.includes("mgmt")) continue;
          const v = store.getItem(k) || "";
          const match = v.match(/sk-or-v1-[a-zA-Z0-9]{20,}/);
          if (match) return match[0];
        }
      } catch (_) {}
    }
    return "";
  }

  // 현재 뷰포트 안에 실제로 표시 중인 하단 채팅 입력창만 정확히 선택
  function getBottomTextarea() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const textareas = Array.from(document.querySelectorAll("textarea")).filter((el) => {
      if (el.closest("#spindle-ghost-panel") || el.closest("#spindle-ghost-cfg-modal")) return false;
      if (el.offsetParent === null && window.getComputedStyle(el).position !== "fixed") return false;
      const r = el.getBoundingClientRect();
      return (
        r.width > 120 &&
        r.height > 0 &&
        r.top > vh * 0.4 &&
        r.bottom <= vh + 10 &&
        r.left >= -5 &&
        r.right <= vw + 5
      );
    });
    if (textareas.length === 0) return null;
    // 화면 가장 아래에 위치한 입력창을 선택
    textareas.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    return textareas[textareas.length - 1];
  }

  function detectCharacterNameFromHeader() {
    try {
      const blacklisted = /^(자료|메뉴|설정|채팅|목록|검색|프로필|추론|프리셋|연결|탐색기|배경화면|정규식|분기|테마|확장|횟수|weaver|loom|lumiverse|openrouter|gemini|claude|gpt|gemma)$/i;
      const isInvalidName = (str) => {
        if (!str || str.length < 2 || str.length > 20) return true;
        if (blacklisted.test(str)) return true;
        if (/^[\d\s.,:/"'=\-+#@!?()[\]{}]+$/.test(str)) return true;
        if (str.includes("=")) return true;
        return false;
      };

      const topTexts = Array.from(document.querySelectorAll("header *, nav *, div, span, h1, h2, h3, p")).filter((el) => {
        if (el.children.length > 0) return false;
        if (el.closest("article, [data-message-id], [class*='message' i]")) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= 2 && r.top <= 56 && r.left >= 32 && r.left <= window.innerWidth * 0.65;
      });

      for (const el of topTexts) {
        const txt = (el.textContent || "").trim();
        if (isInvalidName(txt)) continue;
        const parentTxt = (el.parentElement?.parentElement?.innerText || "").trim();
        if (parentTxt.includes("·") || /gemini|claude|gpt|argon|flash|carbon|gemma/i.test(parentTxt)) {
          return txt;
        }
      }

      if (document.title) {
        const t = document.title.split(/[-|·]/)[0].trim();
        if (!isInvalidName(t)) return t;
      }

      for (const el of topTexts) {
        const txt = (el.textContent || "").trim();
        if (!isInvalidName(txt) && /[가-힣a-zA-Z]/.test(txt)) {
          return txt;
        }
      }
    } catch (_) {}
    return "현재 채팅방";
  }

  function getCurrentRoomKey() {
    const pathPart = `${window.location.pathname || ""}${window.location.search || ""}${window.location.hash || ""}`.trim();
    const charName = detectCharacterNameFromHeader();
    const rawId = `${pathPart}::${charName}`;
    return GHOST_HIST_PREFIX + encodeURIComponent(rawId);
  }

  function loadRoomHistory(roomKey) {
    try {
      const raw = JSON.parse(localStorage.getItem(roomKey) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch (_) {
      return [];
    }
  }

  function saveRoomHistory(roomKey, historyList) {
    if (!roomKey) return;
    try {
      localStorage.setItem(roomKey, JSON.stringify(historyList.slice(-40)));
    } catch (_) {}
  }

  function scheduleSettleSync() {
    settleTimers.forEach((id) => clearTimeout(id));
    settleTimers = [120, 350, 700].map((delay) =>
      setTimeout(() => {
        applyTextareaGhostStyle(getBottomTextarea());
        updateGhostPanelLayout();
      }, delay)
    );
  }

  function syncRoomHistoryIfChanged() {
    const currentKey = getCurrentRoomKey();
    if (currentKey === activeRoomKey) return false;

    activeRoomKey = currentKey;
    ghostHistory = loadRoomHistory(activeRoomKey);
    renderAllGhostHistory();
    scheduleSettleSync();
    return true;
  }

  const formatObjectText = (obj, excludeRegex = /^(id|uuid|avatar|image|thumbnail|icon|createdAt|updatedAt|created_at|updated_at|chatCount|messageCount|tags|summary|summaries|messages|key|scope|type|schema|readonly|writable|avatarImageId|userId|user_id)$/i) => {
    if (!obj || typeof obj !== "object") return "";
    const out = [];
    for (const [k, v] of Object.entries(obj)) {
      if (excludeRegex.test(k)) continue;
      if (typeof v === "string" && v.trim().length > 0) {
        out.push(`- ${k}: ${v.trim()}`);
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        for (const [subK, subV] of Object.entries(v)) {
          if (!excludeRegex.test(subK) && typeof subV === "string" && subV.trim().length > 0) {
            out.push(`- ${k}.${subK}: ${subV.trim()}`);
          }
        }
      }
    }
    return out.join("\n");
  };

  function scanJsonForPersonas(node, depth = 0, targetId = null) {
    if (!node || typeof node !== "object" || depth > 5) return;
    if (Array.isArray(node)) {
      for (let i = 0; i < Math.min(node.length, 80); i++) {
        scanJsonForPersonas(node[i], depth + 1, targetId);
      }
      return;
    }

    const idVal = node.id || node.personaId || node.persona_id;
    const isTargetMatch = targetId && idVal === targetId;
    const descVal = node.description || node.prompt || node.bio || node.persona || node.content || node.appearance || node.personality || node.note;
    const nameVal = node.name || node.title || node.displayName;

    if (typeof idVal === "string" && idVal.length >= 16) {
      if (isTargetMatch || typeof descVal === "string" || (typeof nameVal === "string" && ("isDefault" in node || "avatarImageId" in node || "persona" in node))) {
        const formatted = formatObjectText(node);
        if (formatted) {
          savePersonaToCache(idVal, formatted);
        }
      }
    }

    for (const v of Object.values(node)) {
      if (v && typeof v === "object") {
        scanJsonForPersonas(v, depth + 1, targetId);
      }
    }
  }

  const origResponseJson = Response.prototype.json;
  Response.prototype.json = async function (...args) {
    const data = await origResponseJson.apply(this, args);
    try {
      const url = this.url || "";
      if (!url.includes("openrouter.ai") && data && typeof data === "object") {
        scanJsonForPersonas(data, 0, null);
      }
    } catch (_) {}
    return data;
  };

  async function tryFetchBackendPersonaById(personaId) {
    if (!personaId) return "";
    const endpoints = [
      `/api/personas/${encodeURIComponent(personaId)}`,
      `/api/personas`,
      `/api/user/personas`,
      `/api/v1/personas/${encodeURIComponent(personaId)}`,
      `/api/v1/personas`
    ];

    for (const ep of endpoints) {
      try {
        const res = await fetch(ep, {
          method: "GET",
          credentials: "same-origin",
          headers: { Accept: "application/json" }
        });
        if (!res.ok) continue;
        const ct = res.headers.get("content-type") || "";
        if (!ct.includes("application/json")) continue;

        const data = await res.json();
        scanJsonForPersonas(data, 0, personaId);
        const cache = loadPersonaCache();
        if (cache[personaId]) {
          return cache[personaId];
        }
      } catch (_) {}
    }
    return "";
  }

  async function runStorageDiagnostics(charName) {
    const lines = [];
    lines.push(`[진단 리포트 — 대상: ${charName}]`);
    lines.push(`URL: ${window.location.pathname}${window.location.search}${window.location.hash}`);

    try {
      if (typeof ctx?.state?.get === "function") {
        const pId = await ctx.state.get("persona.activeId");
        const cAct = await ctx.state.get("chat.active");
        lines.push(`\n1) persona.activeId: ${JSON.stringify(pId)}`);
        lines.push(`2) chat.active: ${JSON.stringify(cAct)}`);
      }
    } catch (e) {
      lines.push(`\n1) state.get 오류: ${e?.message}`);
    }

    try {
      if (ctx?.tokens && typeof ctx.tokens === "object") {
        lines.push(`\n3) ctx.tokens keys: ${Object.keys(ctx.tokens).join(", ")}`);
      }
    } catch (_) {}

    return lines.join("\n");
  }

  async function fetchSpindleCharacterAndPersona(charNameHint, roomKey) {
    const charSections = [];
    const personaSections = [];
    const debugNotes = [];

    const manualNote = loadRoomNote(roomKey);
    if (manualNote) {
      charSections.push(`[사용자 추가 메모]\n${manualNote}`);
    }

    try {
      let activeChat = null;
      if (typeof ctx?.getActiveChat === "function") {
        try {
          activeChat = await ctx.getActiveChat();
        } catch (e) {
          debugNotes.push(`getActiveChat: ${e?.message}`);
        }
      }

      const charId = activeChat?.characterId || activeChat?.character_id || null;

      let charObj = null;
      if (charId && typeof ctx?.characters?.get === "function") {
        try {
          charObj = await ctx.characters.get(charId);
        } catch (e) {
          debugNotes.push(`characters.get: ${e?.message}`);
        }
      }

      if (charObj && typeof charObj === "object") {
        const cText = formatObjectText(charObj);
        if (cText) {
          charSections.push(`[캐릭터 원문 설정 (${charObj.name || charNameHint})]\n${cText}`);
        }
      }

      let activePersonaId = null;
      let chatActiveState = null;

      if (typeof ctx?.state?.get === "function") {
        try {
          activePersonaId = await ctx.state.get("persona.activeId");
        } catch (_) {}
        try {
          chatActiveState = await ctx.state.get("chat.active");
        } catch (_) {}
      }

      const resolvedPersonaId =
        (typeof activePersonaId === "string" ? activePersonaId : activePersonaId?.id || activePersonaId?.value) ||
        chatActiveState?.personaId ||
        chatActiveState?.persona_id ||
        null;

      if (resolvedPersonaId) {
        debugNotes.push(`activePersonaId=${resolvedPersonaId}`);
      }

      const seenPersona = new Set();
      const addRealPersona = (label, candidate) => {
        if (!candidate) return;
        if (typeof candidate === "object" && !Array.isArray(candidate) && ("key" in candidate) && ("scope" in candidate || "writable" in candidate)) {
          return;
        }
        let text = "";
        if (typeof candidate === "string" && candidate.trim().length > 1 && candidate.trim() !== resolvedPersonaId) {
          text = candidate.trim();
        } else if (Array.isArray(candidate) && candidate.length > 0) {
          const picked =
            candidate.find((x) => x && (x.id === resolvedPersonaId || x.isActive || x.active || x.selected || x.isDefault)) ||
            candidate[0];
          text = formatObjectText(picked);
        } else if (typeof candidate === "object") {
          text = formatObjectText(candidate);
        }
        if (text && !seenPersona.has(text)) {
          seenPersona.add(text);
          personaSections.push(label ? `[${label}]\n${text}` : text);
        }
      };

      if (resolvedPersonaId) {
        const cache = loadPersonaCache();
        if (cache[resolvedPersonaId]) {
          addRealPersona("유저 페르소나 원문", cache[resolvedPersonaId]);
        }
      }

      if (personaSections.length === 0 && resolvedPersonaId) {
        const fetchedPersona = await tryFetchBackendPersonaById(resolvedPersonaId);
        if (fetchedPersona) {
          addRealPersona("유저 페르소나 원문", fetchedPersona);
        }
      }

      if (personaSections.length === 0 && resolvedPersonaId && typeof ctx?.characters?.get === "function") {
        try {
          const maybePersona = await ctx.characters.get(resolvedPersonaId);
          if (maybePersona && typeof maybePersona === "object") {
            addRealPersona("유저 페르소나 원문", maybePersona);
          }
        } catch (_) {}
      }
    } catch (err) {
      debugNotes.push(`Spindle API: ${err?.message}`);
    }

    return {
      characterPromptText: charSections.join("\n\n").slice(0, 11000),
      personaPromptText: personaSections.join("\n\n").slice(0, 4500),
      debugNotes: debugNotes.join(" | ")
    };
  }

  // 하단 입력 독 바로 위 좌표를 계산 (방 전환 시 화면 중간으로 붕 뜨는 현상 방지)
  function getPanelBottomPx() {
    const layoutH = window.innerHeight;
    const textarea = getBottomTextarea();
    if (!textarea) return 112;

    const tRect = textarea.getBoundingClientRect();
    if (tRect.top < layoutH * 0.55) {
      return 112;
    }

    let dockTop = tRect.top;
    let parent = textarea.parentElement;

    for (let i = 0; i < 4 && parent; i++) {
      const pr = parent.getBoundingClientRect();
      if (pr.height >= 48 && pr.height <= 190 && pr.top <= dockTop && pr.top >= layoutH * 0.58) {
        dockTop = pr.top;
      }
      parent = parent.parentElement;
    }

    const bottomFromLayout = Math.max(72, Math.round(layoutH - dockTop + 8));
    // 입력창이 1~2줄일 때는 최대 210px 이하로 제한해 화면 중앙 침범 차단
    const maxSafeBottom = tRect.height <= 90 ? 210 : Math.round(layoutH * 0.45);
    return Math.min(bottomFromLayout, maxSafeBottom);
  }

  async function collectRecentChatContext(maxMessages = 14) {
    try {
      if (typeof ctx?.messages?.getRecent === "function") {
        const recent = await ctx.messages.getRecent(maxMessages);
        if (Array.isArray(recent) && recent.length > 0) {
          const formatted = recent
            .map((m) => {
              const role = (m.role || m.sender || "").toLowerCase();
              const content = (m.content || m.text || "").trim();
              if (!content) return "";
              const tag = role === "user" || m.isUser ? "[유저(플레이어) 발화]" : "[상대 캐릭터(AI) 발화]";
              return `${tag}\n${content}`;
            })
            .filter(Boolean);
          if (formatted.length > 0) {
            return formatted.join("\n\n---\n\n");
          }
        }
      }
    } catch (_) {}

    const messages = [];
    const screenMidX = window.innerWidth / 2;

    const blocks = Array.from(
      document.querySelectorAll("[class*='message' i], [data-message-id], article")
    ).filter((el) => {
      if (el.closest("#spindle-ghost-panel")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 80 && r.height > 20;
    });

    const seenTexts = new Set();
    for (const el of blocks) {
      const clone = el.cloneNode(true);
      clone.querySelectorAll("button, nav, style, script").forEach((n) => n.remove());
      const txt = (clone.innerText || "").trim();
      if (!txt || txt.length < 4 || seenTexts.has(txt)) continue;
      seenTexts.add(txt);

      const r = el.getBoundingClientRect();
      const centerX = r.left + r.width / 2;
      const isNarrowRightBubble = r.width < window.innerWidth * 0.78 && centerX > screenMidX + 18;
      const hasUserAttr =
        /user|human|self|mine|right/i.test(el.className || "") ||
        el.getAttribute("data-role") === "user" ||
        el.getAttribute("data-is-user") === "true";

      const speakerTag = isNarrowRightBubble || hasUserAttr ? "[유저(플레이어) 발화]" : "[상대 캐릭터(AI) 발화]";
      messages.push(`${speakerTag}\n${txt}`);
    }

    return messages.slice(-maxMessages).join("\n\n---\n\n");
  }

  function escapeHtml(str) {
    return (str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "<br/>");
  }

  async function copyPlainText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
  }

  function createBubbleElement(role, text, isTemp = false) {
    const bubble = document.createElement("div");
    if (isTemp) bubble.id = "spindle-ghost-loading";

    const isUser = role === "user";

    bubble.setAttribute(
      "style",
      [
        `align-self: ${isUser ? "flex-end" : "flex-start"}`,
        "max-width: 90%",
        `background: ${isUser ? "rgba(139, 92, 246, 0.2)" : "rgba(30, 27, 46, 0.96)"}`,
        `border: 1px dashed ${isUser ? "rgba(196, 181, 253, 0.7)" : "rgba(139, 92, 246, 0.55)"}`,
        "border-radius: 14px",
        "padding: 10px 13px",
        "color: #ede9fe",
        "font-size: 13.5px",
        "line-height: 1.55",
        "word-break: break-word",
        "flex-shrink: 0"
      ].join(";")
    );

    const headerTag = isUser
      ? `<div style="font-size:11px; font-weight:700; color:#c4b5fd; margin-bottom:4px;">👻 나</div>`
      : `<div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:5px;">
           <span style="font-size:11px; font-weight:700; color:#a78bfa;">👻 고스트 AI</span>
           <button type="button" class="sgh-copy-btn" style="
             background:transparent; border:none; color:#c4b5fd; font-size:11px; cursor:pointer; padding:0 2px;
           ">복사</button>
         </div>`;

    bubble.innerHTML = `${headerTag}<div>${escapeHtml(text)}</div>`;

    const copyBtn = bubble.querySelector(".sgh-copy-btn");
    if (copyBtn) {
      copyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        copyPlainText(text);
        copyBtn.textContent = "복사됨!";
        setTimeout(() => {
          copyBtn.textContent = "복사";
        }, 1200);
      });
    }

    return bubble;
  }

  function renderAllGhostHistory() {
    const panel = document.getElementById("spindle-ghost-panel");
    if (!panel) return;

    const titleEl = panel.querySelector("#sgh-panel-title");
    const charName = detectCharacterNameFromHeader();
    if (titleEl) {
      titleEl.textContent = charName !== "현재 채팅방" ? `👻 ${charName} · 고스트 대화창` : "👻 고스트 대화창";
    }

    const thread = panel.querySelector("#spindle-ghost-thread");
    if (!thread) return;

    thread.innerHTML = "";
    if (ghostHistory.length === 0) {
      thread.innerHTML = `
        <div id="sgh-empty-hint" style="display:flex; flex-direction:column; align-items:center; gap:8px; padding:6px 0;">
          <div style="font-size:12px; color:#9ca3af; text-align:center;">
            ${escapeHtml(charName)} 전용 고스트 모드입니다. 아래 입력창에 질문을 입력해 보세요.
          </div>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; justify-content:center;">
            <span style="font-size:11px; color:#6b7280;">명령어:</span>
            <button type="button" class="sgh-cmd-chip" data-cmd="/연동확인" style="
              background:rgba(139, 92, 246, 0.16); border:1px dashed rgba(167, 139, 250, 0.5);
              border-radius:999px; color:#c4b5fd; font-size:11px; padding:3px 9px; cursor:pointer;
            ">/연동확인</button>
            <button type="button" class="sgh-cmd-chip" data-cmd="/진단" style="
              background:rgba(139, 92, 246, 0.16); border:1px dashed rgba(167, 139, 250, 0.5);
              border-radius:999px; color:#c4b5fd; font-size:11px; padding:3px 9px; cursor:pointer;
            ">/진단</button>
          </div>
        </div>
      `;
      thread.querySelectorAll(".sgh-cmd-chip").forEach((chip) => {
        chip.addEventListener("click", (e) => {
          e.stopPropagation();
          sendGhostMessage(chip.dataset.cmd);
        });
      });
      return;
    }

    for (const msg of ghostHistory) {
      thread.appendChild(createBubbleElement(msg.role, msg.content, false));
    }
    requestAnimationFrame(() => {
      thread.scrollTop = thread.scrollHeight;
    });
  }

  function updateGhostPanelLayout() {
    let panel = document.getElementById("spindle-ghost-panel");
    const hasChatInput = Boolean(getBottomTextarea());

    if (!isGhostActive || !hasChatInput) {
      if (panel) panel.style.display = "none";
      return panel ? panel.querySelector("#spindle-ghost-thread") : null;
    }

    if (!panel) {
      panel = document.createElement("div");
      panel.id = "spindle-ghost-panel";
      panel.innerHTML = `
        <div id="spindle-ghost-panel-header" style="
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 8px 13px;
          border-bottom: 1px dashed rgba(167, 139, 250, 0.35);
          background: rgba(20, 18, 32, 0.96);
          flex-shrink: 0;
        ">
          <span id="sgh-panel-title" style="font-size: 12px; font-weight: 700; color: #c4b5fd;">👻 고스트 대화창</span>
          <div style="display: flex; align-items: center; gap: 10px;">
            <button type="button" id="sgh-panel-clear" style="
              background: transparent; border: none; color: #9ca3af; font-size: 11px; cursor: pointer; padding: 2px 4px;
            ">이 방 비우기</button>
            <button type="button" id="sgh-panel-hide" style="
              background: transparent; border: none; color: #d1d5db; font-size: 14px; cursor: pointer; padding: 0 4px;
            " title="고스트 모드 끄기">✕</button>
          </div>
        </div>
        <div id="spindle-ghost-thread" style="
          flex: 1;
          overflow-y: auto;
          overscroll-behavior: contain;
          -webkit-overflow-scrolling: touch;
          padding: 12px 12px 14px 12px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        "></div>
      `;

      document.documentElement.appendChild(panel);

      panel.querySelector("#sgh-panel-clear").addEventListener("click", (e) => {
        e.stopPropagation();
        ghostHistory = [];
        saveRoomHistory(activeRoomKey, ghostHistory);
        renderAllGhostHistory();
      });

      panel.querySelector("#sgh-panel-hide").addEventListener("click", (e) => {
        e.stopPropagation();
        lastToggleAt = Date.now();
        isGhostActive = false;
        syncGhostUI();
      });

      renderAllGhostHistory();
    }

    const titleEl = panel.querySelector("#sgh-panel-title");
    const charName = detectCharacterNameFromHeader();
    if (titleEl) {
      titleEl.textContent = charName !== "현재 채팅방" ? `👻 ${charName} · 고스트 대화창` : "👻 고스트 대화창";
    }

    const thread = panel.querySelector("#spindle-ghost-thread");
    if (thread && ghostHistory.length === 0 && !thread.querySelector("#sgh-empty-hint")) {
      renderAllGhostHistory();
    }

    const viewH = window.innerHeight;
    const bottomOffset = getPanelBottomPx();
    const maxH = Math.max(120, Math.min(Math.round(viewH * 0.44), viewH - bottomOffset - 68));

    panel.setAttribute(
      "style",
      [
        "position: fixed !important",
        "left: 10px !important",
        "right: 10px !important",
        `bottom: ${bottomOffset}px !important`,
        "max-width: 740px !important",
        "margin: 0 auto !important",
        `max-height: ${maxH}px !important`,
        "background: rgba(16, 15, 25, 0.96) !important",
        "backdrop-filter: blur(12px) !important",
        "border: 1.5px dashed rgba(167, 139, 250, 0.65) !important",
        "border-radius: 16px !important",
        "box-shadow: 0 12px 34px rgba(0, 0, 0, 0.65) !important",
        "display: flex !important",
        "flex-direction: column !important",
        "overflow: hidden !important",
        "z-index: 2147483635 !important",
        "pointer-events: auto !important"
      ].join(";")
    );

    return thread;
  }

  function appendGhostBubble(role, text, isTemp = false) {
    const thread = updateGhostPanelLayout();
    if (!thread) return null;

    const hint = thread.querySelector("#sgh-empty-hint");
    if (hint) hint.remove();

    const bubble = createBubbleElement(role, text, isTemp);
    thread.appendChild(bubble);
    requestAnimationFrame(() => {
      thread.scrollTop = thread.scrollHeight;
    });
    return bubble;
  }

  async function sendGhostMessage(userPrompt) {
    const trimmedPrompt = userPrompt.trim();
    if (!trimmedPrompt || isRequesting) return;

    syncRoomHistoryIfChanged();
    const targetRoomKey = activeRoomKey;
    const charName = detectCharacterNameFromHeader();

    if (/^\/(진단|diag|debug)$/i.test(trimmedPrompt)) {
      isRequesting = true;
      try {
        ghostHistory.push({ role: "user", content: trimmedPrompt });
        saveRoomHistory(targetRoomKey, ghostHistory);
        appendGhostBubble("user", trimmedPrompt);

        const loadingEl = appendGhostBubble("assistant", "내부 저장소 구조 확인 중...", true);
        const report = await runStorageDiagnostics(charName);
        if (loadingEl) loadingEl.remove();

        ghostHistory.push({ role: "assistant", content: report });
        saveRoomHistory(targetRoomKey, ghostHistory);
        appendGhostBubble("assistant", report);
        copyPlainText(report);
      } finally {
        isRequesting = false;
      }
      return;
    }

    if (/^\/(연동확인|check)$/i.test(trimmedPrompt)) {
      isRequesting = true;
      try {
        ghostHistory.push({ role: "user", content: trimmedPrompt });
        saveRoomHistory(targetRoomKey, ghostHistory);
        appendGhostBubble("user", trimmedPrompt);

        const loadingEl = appendGhostBubble("assistant", "연동 상태 확인 중...", true);
        const { characterPromptText, personaPromptText, debugNotes } = await fetchSpindleCharacterAndPersona(charName, targetRoomKey);
        if (loadingEl) loadingEl.remove();

        const statusMsg = [
          `[Spindle API 연동 상태 — ${charName}]`,
          `- 캐릭터 프롬프트: ${characterPromptText ? `연동됨 (${characterPromptText.length}자)` : "미감지"}`,
          `- 유저 페르소나: ${personaPromptText ? `연동됨 (${personaPromptText.length}자)` : "미감지"}`,
          debugNotes ? `- 상세 정보: ${debugNotes}` : ""
        ].filter(Boolean).join("\n");

        ghostHistory.push({ role: "assistant", content: statusMsg });
        saveRoomHistory(targetRoomKey, ghostHistory);
        appendGhostBubble("assistant", statusMsg);
      } finally {
        isRequesting = false;
      }
      return;
    }

    const apiKey = findOpenRouterApiKey();
    if (!apiKey) {
      appendGhostBubble(
        "assistant",
        "⚠️ OpenRouter API 키를 찾지 못했습니다. 상단 유령 버튼 옆 [⚙️] 아이콘을 눌러 API 키를 한 번 입력해 주세요."
      );
      return;
    }

    isRequesting = true;
    ghostHistory.push({ role: "user", content: trimmedPrompt });
    saveRoomHistory(targetRoomKey, ghostHistory);
    appendGhostBubble("user", trimmedPrompt);

    const loadingEl = appendGhostBubble("assistant", "분석 중...", true);

    const cfg = loadCfg();
    const [recentChat, promptData] = await Promise.all([
      collectRecentChatContext(14),
      fetchSpindleCharacterAndPersona(charName, targetRoomKey)
    ]);

    const { characterPromptText, personaPromptText } = promptData;

    const promptSections = [
      `당신은 현재 진행 중인 롤플레이 채팅을 밖에서 함께 지켜보는 '고스트 어시스턴트'입니다.`,
      `[역할 구분 핵심 규칙 — 절대 혼동 금지]`,
      `1. 지금 당신에게 질문하는 사람(사용자)은 '[유저(플레이어) 발화]'를 직접 조종하는 플레이어입니다.`,
      `2. '[상대 캐릭터(AI) 발화]'는 AI가 연기하는 상대방 캐릭터(${charName})의 서술입니다. 상대 캐릭터의 지문이나 상태창에 여러 인물이 언급되더라도, 플레이어가 조종하는 주인공(유저)과 상대 AI 캐릭터를 절대 뒤바꾸지 마세요.`,
      `3. 아래 제공되는 [캐릭터 원문 설정], [유저 페르소나 설정], [최근 대화 내역]을 종합해 사용자의 질문(상대 캐릭터의 프로필·과거사·현재 심리·숨겨진 의도·공략 팁·다음 인풋 추천 등)에 대해 메타 시점에서 명확하게 답변해 주세요.`,
      `4. 캐릭터로 빙의해 대사를 치지 말고, 관찰자/조언자 톤의 한국어로 답변하세요.`
    ];

    if (characterPromptText) {
      promptSections.push(`\n[캐릭터 원문 설정]\n${characterPromptText}`);
    }
    if (personaPromptText) {
      promptSections.push(`\n[유저 페르소나 설정]\n${personaPromptText}`);
    }
    promptSections.push(`\n[최근 대화 내역]\n${recentChat || "(아직 대화 내역이 없습니다)"}`);

    const systemInstruction = promptSections.join("\n");

    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          "HTTP-Referer": "https://lumiverse.ai",
          "X-Title": "Lumiverse Ghost Mode"
        },
        body: JSON.stringify({
          model: cfg.model || "google/gemma-4-26b-a4b-it",
          messages: [
            { role: "system", content: systemInstruction },
            ...ghostHistory.slice(-8)
          ]
        })
      });

      const data = await res.json();
      if (loadingEl) loadingEl.remove();

      if (!res.ok) {
        const errMsg = data?.error?.message || `HTTP ${res.status} 오류`;
        if (activeRoomKey === targetRoomKey) {
          appendGhostBubble("assistant", `⚠️ 호출 실패: ${errMsg}`);
        }
      } else {
        const reply = data?.choices?.[0]?.message?.content?.trim() || "(응답이 비어 있습니다)";
        const targetHist = activeRoomKey === targetRoomKey ? ghostHistory : loadRoomHistory(targetRoomKey);
        targetHist.push({ role: "assistant", content: reply });
        saveRoomHistory(targetRoomKey, targetHist);

        if (activeRoomKey === targetRoomKey) {
          appendGhostBubble("assistant", reply);
        }
      }
    } catch (err) {
      if (loadingEl) loadingEl.remove();
      if (activeRoomKey === targetRoomKey) {
        appendGhostBubble("assistant", `⚠️ 네트워크 오류: ${err?.message || "연결 실패"}`);
      }
    } finally {
      isRequesting = false;
    }
  }

  async function openGhostSettingsModal() {
    const existing = document.getElementById("spindle-ghost-cfg-modal");
    if (existing) existing.remove();

    syncRoomHistoryIfChanged();
    const cfg = loadCfg();
    const detectedKey = findOpenRouterApiKey();
    const charName = detectCharacterNameFromHeader();
    const { characterPromptText, personaPromptText } = await fetchSpindleCharacterAndPersona(charName, activeRoomKey);
    const currentNote = loadRoomNote(activeRoomKey);
    const hasAutoData = Boolean(characterPromptText || personaPromptText);

    const modal = document.createElement("div");
    modal.id = "spindle-ghost-cfg-modal";
    modal.setAttribute(
      "style",
      [
        "position: fixed !important",
        "inset: 0 !important",
        "background: rgba(8, 8, 12, 0.84) !important",
        "backdrop-filter: blur(8px) !important",
        "z-index: 2147483647 !important",
        "display: flex !important",
        "align-items: center !important",
        "justify-content: center !important",
        "padding: 18px !important",
        "box-sizing: border-box !important"
      ].join(";")
    );

    modal.innerHTML = `
      <div style="
        width:100%; max-width:370px; max-height:85vh; overflow-y:auto; background:#1b1a24;
        border:1.5px dashed rgba(167, 139, 250, 0.5); border-radius:20px;
        padding:20px 18px; color:#f3f4f6;
        font-family:-apple-system, BlinkMacSystemFont, sans-serif;
        display:flex; flex-direction:column; gap:14px;
        box-shadow:0 24px 50px rgba(0,0,0,0.8);
      ">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <span style="font-size:16px; font-weight:700;">👻 고스트 모드 설정</span>
          <button id="sgh-cfg-close" type="button" style="
            background:transparent; border:none; color:#9ca3af; font-size:20px; cursor:pointer;
          ">✕</button>
        </div>

        <div>
          <div style="font-size:12px; color:#c4b5fd; font-weight:600; margin-bottom:6px;">사용할 OpenRouter 모델 ID</div>
          <input id="sgh-model-input" type="text" value="${cfg.model}" placeholder="예: google/gemma-4-26b-a4b-it" style="
            width:100%; box-sizing:border-box; background:#121118; border:1px solid #374151;
            border-radius:10px; padding:10px 12px; color:#fff; font-size:13px; outline:none;
          " />
          <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:8px;">
            <button type="button" class="sgh-preset-model" data-m="google/gemma-4-26b-a4b-it" style="
              background:#262436; border:1px solid #3f3d56; border-radius:7px; color:#6ee7b7; font-size:11px; padding:4px 8px; cursor:pointer;
            ">gemma-4-26b (초저가·추천)</button>
            <button type="button" class="sgh-preset-model" data-m="google/gemma-4-31b-it" style="
              background:#262436; border:1px solid #3f3d56; border-radius:7px; color:#ddd6fe; font-size:11px; padding:4px 8px; cursor:pointer;
            ">gemma-4-31b (고성능)</button>
            <button type="button" class="sgh-preset-model" data-m="openrouter/free" style="
              background:#262436; border:1px solid #3f3d56; border-radius:7px; color:#ddd6fe; font-size:11px; padding:4px 8px; cursor:pointer;
            ">openrouter/free (무료)</button>
          </div>
        </div>

        <div>
          <div style="font-size:12px; color:#9ca3af; margin-bottom:5px;">
            OpenRouter API 키 ${detectedKey ? "<span style='color:#34d399;'>(자동 감지됨)</span>" : "<span style='color:#fca5a5;'>(직접 입력 필요)</span>"}
          </div>
          <input id="sgh-key-input" type="password" value="${cfg.customApiKey}" placeholder="${detectedKey ? "자동 감지된 키 사용 중 (비워두면 유지)" : "sk-or-v1-..."}" style="
            width:100%; box-sizing:border-box; background:#121118; border:1px solid #374151;
            border-radius:10px; padding:10px 12px; color:#fff; font-size:13px; outline:none;
          " />
        </div>

        <div>
          <div style="font-size:12px; color:#c4b5fd; font-weight:600; margin-bottom:5px;">
            ${escapeHtml(charName)} 방 연동 상태
            ${hasAutoData ? "<span style='color:#34d399; font-weight:400;'>(Spindle 자동 연동됨)</span>" : "<span style='color:#9ca3af; font-weight:400;'>(추가 메모 가능)</span>"}
          </div>
          <textarea id="sgh-note-input" rows="3" placeholder="자동 연동 외에 추가로 참고시킬 설정이 있으면 입력하세요." style="
            width:100%; box-sizing:border-box; background:#121118; border:1px solid #374151;
            border-radius:10px; padding:9px 11px; color:#f3f4f6; font-size:12.5px; line-height:1.45;
            resize:vertical; outline:none; font-family:inherit;
          ">${escapeHtml(currentNote)}</textarea>
        </div>

        <button id="sgh-cfg-save" type="button" style="
          width:100%; padding:11px 0; border-radius:11px; border:none;
          background:#8b5cf6; color:#fff; font-size:14px; font-weight:700; cursor:pointer;
        ">설정 저장</button>
      </div>
    `;

    document.documentElement.appendChild(modal);

    const modelInput = modal.querySelector("#sgh-model-input");
    const keyInput = modal.querySelector("#sgh-key-input");
    const noteInput = modal.querySelector("#sgh-note-input");

    modal.querySelectorAll(".sgh-preset-model").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        modelInput.value = btn.dataset.m;
      });
    });

    modal.querySelector("#sgh-cfg-save").addEventListener("click", (e) => {
      e.stopPropagation();
      saveCfg({
        model: modelInput.value.trim() || "google/gemma-4-26b-a4b-it",
        customApiKey: keyInput.value.trim()
      });
      saveRoomNote(activeRoomKey, noteInput.value);
      modal.remove();
    });

    modal.querySelector("#sgh-cfg-close").addEventListener("click", () => modal.remove());
    modal.addEventListener("click", (e) => {
      if (e.target === modal) modal.remove();
    });
  }

  function applyTextareaGhostStyle(textarea) {
    // 현재 화면의 모든 하단 입력창에 대해 활성/비활성 스타일 동기화
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const allBottomInputs = Array.from(document.querySelectorAll("textarea")).filter((el) => {
      if (el.closest("#spindle-ghost-panel") || el.closest("#spindle-ghost-cfg-modal")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 120 && r.height > 0 && r.top > vh * 0.4 && r.left >= -5 && r.right <= vw + 5;
    });

    for (const ta of allBottomInputs) {
      const wrapper = ta.parentElement;
      if (isGhostActive) {
        if (ta.placeholder !== "👻") {
          if (!ta.dataset.origPlaceholder) {
            ta.dataset.origPlaceholder = ta.placeholder || "메시지 입력...";
          }
          ta.placeholder = "👻";
        }
        if (wrapper) {
          wrapper.style.outline = "1.5px dashed #a78bfa";
          wrapper.style.backgroundColor = "rgba(139, 92, 246, 0.08)";
        }
      } else {
        if (ta.dataset.origPlaceholder && ta.placeholder === "👻") {
          ta.placeholder = ta.dataset.origPlaceholder;
        }
        if (wrapper) {
          wrapper.style.outline = "";
          wrapper.style.backgroundColor = "";
        }
      }
    }
  }

  function syncGhostUI() {
    syncRoomHistoryIfChanged();

    const textarea = getBottomTextarea();
    const ghostBtn = document.getElementById("spindle-ghost-toggle-btn");
    const cfgBtn = document.getElementById("spindle-ghost-cfg-btn");

    if (ghostBtn) {
      ghostBtn.style.background = isGhostActive ? "rgba(139, 92, 246, 0.32)" : "transparent";
      ghostBtn.style.border = isGhostActive ? "1px dashed #a78bfa" : "1px solid transparent";
      ghostBtn.style.color = isGhostActive ? "#ddd6fe" : "#9ca3af";
    }
    if (cfgBtn) {
      cfgBtn.style.display = isGhostActive ? "inline-flex" : "none";
    }

    applyTextareaGhostStyle(textarea);
    updateGhostPanelLayout();
  }

  const clearTextareaValue = (textarea) => {
    const proto = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
    if (proto && proto.set) {
      proto.set.call(textarea, "");
    } else {
      textarea.value = "";
    }
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const executeGhostSubmit = (e) => {
    if (!isGhostActive) return false;

    const textarea = getBottomTextarea();
    if (!textarea) return false;

    const val = (textarea.value || "").trim();

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (!val) return true;

    const now = Date.now();
    if (now - lastInterceptAt < 450) {
      clearTextareaValue(textarea);
      return true;
    }
    lastInterceptAt = now;

    clearTextareaValue(textarea);
    sendGhostMessage(val);
    return true;
  };

  const isSendButtonTarget = (target) => {
    if (!target) return false;
    if (
      target.closest("#spindle-ghost-panel") ||
      target.closest("#spindle-ghost-toggle-btn") ||
      target.closest("#spindle-ghost-cfg-btn")
    ) {
      return false;
    }

    const textarea = getBottomTextarea();
    if (!textarea) return false;
    const tRect = textarea.getBoundingClientRect();

    const btn = target.closest("button, [role='button']");
    if (!btn) return false;
    const bRect = btn.getBoundingClientRect();

    const isBottomArea = bRect.top >= tRect.top - 20 && bRect.bottom <= tRect.bottom + 25;
    const isRightSendArea = bRect.left >= Math.min(tRect.right - 20, window.innerWidth * 0.75);
    return isBottomArea && isRightSendArea;
  };

  const onCaptureTouchOrClick = (e) => {
    if (!isGhostActive) return;
    if (isSendButtonTarget(e.target)) {
      executeGhostSubmit(e);
    }
  };

  const onCaptureSubmit = (e) => {
    if (!isGhostActive) return;
    executeGhostSubmit(e);
  };

  const interceptEvents = ["pointerdown", "touchstart", "touchend", "mousedown", "click"];
  interceptEvents.forEach((evtType) => {
    document.addEventListener(evtType, onCaptureTouchOrClick, true);
  });
  document.addEventListener("submit", onCaptureSubmit, true);

  function injectIntoTopHeader() {
    syncGhostUI();

    const existingBtn = document.getElementById("spindle-ghost-toggle-btn");
    if (existingBtn) {
      const er = existingBtn.getBoundingClientRect();
      const parentTxt = (existingBtn.parentElement?.innerText || "").trim();
      const isInsideDrawerTabs = /배경화면|정규식|테마|확장/.test(parentTxt);
      const isInsideMessage = Boolean(existingBtn.closest("article, [data-message-id], [class*='message' i]"));
      if (!isInsideDrawerTabs && !isInsideMessage && er.top >= 0 && er.top <= 58) {
        return;
      }
      existingBtn.remove();
      document.getElementById("spindle-ghost-cfg-btn")?.remove();
    }

    if (!getBottomTextarea()) {
      updateGhostPanelLayout();
      return;
    }

    const topSvgs = Array.from(document.querySelectorAll("svg")).filter((svg) => {
      if (svg.closest("#spindle-ghost-toggle-btn") || svg.closest("#spindle-ghost-cfg-btn")) return false;
      if (svg.closest("article, [data-message-id], [class*='message' i]")) return false;

      const btnParent = svg.closest("button, [role='button'], a");
      if (btnParent && (btnParent.innerText || "").trim().length > 0) return false;

      const r = svg.getBoundingClientRect();
      return (
        r.width >= 12 &&
        r.width <= 32 &&
        r.height >= 12 &&
        r.height <= 32 &&
        r.top >= 2 &&
        r.top <= 56 &&
        r.left >= window.innerWidth * 0.45
      );
    });

    if (topSvgs.length < 2) return;

    topSvgs.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    const rightmostY = topSvgs[topSvgs.length - 1].getBoundingClientRect().top;

    const sameRowSvgs = topSvgs.filter(
      (svg) => Math.abs(svg.getBoundingClientRect().top - rightmostY) <= 14
    );
    if (sameRowSvgs.length < 2) return;

    const firstSvg = sameRowSvgs[0];

    let iconBox = firstSvg;
    while (iconBox.parentElement) {
      const pr = iconBox.parentElement.getBoundingClientRect();
      if (pr.width > 0 && pr.width <= 56 && pr.height > 0 && pr.height <= 56) {
        iconBox = iconBox.parentElement;
      } else {
        break;
      }
    }

    const parent = iconBox.parentElement;
    if (!parent || parent.getBoundingClientRect().height > 72) return;
    if (/배경화면|정규식|테마|확장/.test(parent.innerText || "")) return;

    const iconColor = window.getComputedStyle(firstSvg).color || "#9ca3af";

    const ghostBtn = document.createElement("button");
    ghostBtn.id = "spindle-ghost-toggle-btn";
    ghostBtn.type = "button";
    ghostBtn.title = "고스트 모드 전환";
    ghostBtn.setAttribute(
      "style",
      [
        "background: transparent",
        "border: 1px solid transparent",
        "border-radius: 8px",
        `color: ${iconColor}`,
        "width: 32px",
        "height: 32px",
        "padding: 0",
        "margin-right: 4px",
        "display: inline-flex",
        "align-items: center",
        "justify-content: center",
        "vertical-align: middle",
        "cursor: pointer",
        "flex-shrink: 0",
        "touch-action: manipulation"
      ].join(";")
    );
    ghostBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24"
           fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9 10h.01"/><path d="M15 10h.01"/>
        <path d="M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8z"/>
      </svg>
    `;

    const cfgBtn = document.createElement("button");
    cfgBtn.id = "spindle-ghost-cfg-btn";
    cfgBtn.type = "button";
    cfgBtn.title = "고스트 모델 설정";
    cfgBtn.setAttribute(
      "style",
      [
        "background: transparent",
        "border: none",
        "border-radius: 8px",
        "color: #c4b5fd",
        "width: 28px",
        "height: 32px",
        "padding: 0",
        "margin-right: 4px",
        "display: none",
        "align-items: center",
        "justify-content: center",
        "vertical-align: middle",
        "cursor: pointer",
        "flex-shrink: 0",
        "touch-action: manipulation"
      ].join(";")
    );
    cfgBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24"
           fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="3"/>
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
      </svg>
    `;

    ghostBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const now = Date.now();
      if (now - lastToggleAt < 350) return;
      lastToggleAt = now;

      isGhostActive = !isGhostActive;
      syncGhostUI();
    });

    cfgBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      openGhostSettingsModal();
    });

    parent.insertBefore(cfgBtn, iconBox);
    parent.insertBefore(ghostBtn, cfgBtn);
    syncGhostUI();
  }

  let timer = null;
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(injectIntoTopHeader, 160);
  });

  injectIntoTopHeader();
  observer.observe(document.body, { childList: true, subtree: true });

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", updateGhostPanelLayout);
    window.visualViewport.addEventListener("scroll", updateGhostPanelLayout);
  }
  window.addEventListener("resize", updateGhostPanelLayout);

  window.__spindleGhostCleanup = () => {
    clearTimeout(timer);
    settleTimers.forEach((id) => clearTimeout(id));
    observer.disconnect();
    Response.prototype.json = origResponseJson;
    interceptEvents.forEach((evtType) => {
      document.removeEventListener(evtType, onCaptureTouchOrClick, true);
    });
    document.removeEventListener("submit", onCaptureSubmit, true);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", updateGhostPanelLayout);
      window.visualViewport.removeEventListener("scroll", updateGhostPanelLayout);
    }
    window.removeEventListener("resize", updateGhostPanelLayout);

    document.getElementById("spindle-ghost-toggle-btn")?.remove();
    document.getElementById("spindle-ghost-cfg-btn")?.remove();
    document.getElementById("spindle-ghost-panel")?.remove();
    document.getElementById("spindle-ghost-cfg-modal")?.remove();
  };
}
