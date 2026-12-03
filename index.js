export function setup(ctx) {
  const GHOST_CFG_KEY = "spindle_ghost_mode_cfg_v1";

  const DEFAULT_CFG = {
    model: "google/gemma-4-26b-a4b-it",
    customApiKey: ""
  };

  let isGhostActive = false;
  let ghostHistory = [];
  let isRequesting = false;
  let lastInterceptAt = 0;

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

  function getBottomTextarea() {
    const textareas = Array.from(document.querySelectorAll("textarea")).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 120 && r.height > 0 && r.top > window.innerHeight * 0.4;
    });
    return textareas[textareas.length - 1] || null;
  }

  // 하단 툴바+입력창 전체 높이 측정 (패널이 입력창을 가리지 않도록 위치 자동 계산)
  function getBottomDockHeight() {
    const textarea = getBottomTextarea();
    if (!textarea) return 118;

    let box = textarea.parentElement;
    for (let i = 0; i < 4 && box; i++) {
      const r = box.getBoundingClientRect();
      if (r.height >= 75 && r.height <= 220 && r.bottom >= window.innerHeight - 10) {
        return Math.round(window.innerHeight - r.top + 6);
      }
      box = box.parentElement;
    }
    return Math.max(105, Math.round(window.innerHeight - textarea.getBoundingClientRect().top + 52));
  }

  function collectRecentChatContext(maxMessages = 14) {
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

  function getCharacterName() {
    try {
      if (document.title) {
        const t = document.title.split(/[-|·]/)[0].trim();
        if (t && t.length <= 20 && !/lumiverse/i.test(t)) return t;
      }
    } catch (_) {}
    return "상대 캐릭터";
  }

  // 본편 스크롤과 100% 분리된 독립 오버레이 패널 생성/갱신
  function getOrCreateGhostPanel() {
    let panel = document.getElementById("spindle-ghost-panel");
    const bottomOffset = getBottomDockHeight();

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
          <span style="font-size: 12px; font-weight: 700; color: #c4b5fd;">👻 고스트 대화창</span>
          <div style="display: flex; align-items: center; gap: 10px;">
            <button type="button" id="sgh-panel-clear" style="
              background: transparent; border: none; color: #9ca3af; font-size: 11px; cursor: pointer; padding: 2px 4px;
            ">대화 비우기</button>
            <button type="button" id="sgh-panel-hide" style="
              background: transparent; border: none; color: #d1d5db; font-size: 14px; cursor: pointer; padding: 0 4px;
            " title="고스트 모드 닫기">✕</button>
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
        const thread = panel.querySelector("#spindle-ghost-thread");
        if (thread) thread.innerHTML = "";
      });

      panel.querySelector("#sgh-panel-hide").addEventListener("click", (e) => {
        e.stopPropagation();
        isGhostActive = false;
        syncGhostInputVisuals();
      });
    }

    const showPanel = isGhostActive && ghostHistory.length > 0;
    panel.setAttribute(
      "style",
      [
        "position: fixed !important",
        "left: 10px !important",
        "right: 10px !important",
        `bottom: ${bottomOffset}px !important`,
        "max-width: 740px !important",
        "margin: 0 auto !important",
        "max-height: 48vh !important",
        "background: rgba(16, 15, 25, 0.95) !important",
        "backdrop-filter: blur(12px) !important",
        "border: 1.5px dashed rgba(167, 139, 250, 0.65) !important",
        "border-radius: 16px !important",
        "box-shadow: 0 12px 34px rgba(0, 0, 0, 0.65) !important",
        `display: ${showPanel ? "flex" : "none"} !important`,
        "flex-direction: column !important",
        "overflow: hidden !important",
        "z-index: 2147483635 !important",
        "pointer-events: auto !important"
      ].join(";")
    );

    return panel.querySelector("#spindle-ghost-thread");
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

  function appendGhostBubble(role, text, isTemp = false) {
    const thread = getOrCreateGhostPanel();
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

    thread.appendChild(bubble);
    requestAnimationFrame(() => {
      thread.scrollTop = thread.scrollHeight;
    });
    return bubble;
  }

  async function sendGhostMessage(userPrompt) {
    if (!userPrompt.trim() || isRequesting) return;

    const apiKey = findOpenRouterApiKey();
    if (!apiKey) {
      ghostHistory.push({ role: "assistant", content: "API 키 오류" });
      getOrCreateGhostPanel();
      appendGhostBubble(
        "assistant",
        "⚠️ OpenRouter API 키를 찾지 못했습니다. 상단 유령 버튼 옆 [⚙️] 아이콘을 눌러 API 키를 한 번 입력해 주세요."
      );
      return;
    }

    isRequesting = true;
    ghostHistory.push({ role: "user", content: userPrompt });
    getOrCreateGhostPanel();
    appendGhostBubble("user", userPrompt);

    const loadingEl = appendGhostBubble("assistant", "분석 중...", true);

    const cfg = loadCfg();
    const charName = getCharacterName();
    const recentChat = collectRecentChatContext(14);

    const systemInstruction = [
      `당신은 현재 진행 중인 롤플레이 채팅을 밖에서 함께 지켜보는 '고스트 어시스턴트'입니다.`,
      `[역할 구분 핵심 규칙 — 절대 혼동 금지]`,
      `1. 지금 당신에게 질문하는 사람(사용자)은 '[유저(플레이어) 발화]'를 직접 조종하는 플레이어입니다.`,
      `2. '[상대 캐릭터(AI) 발화]'는 AI가 연기하는 상대방 캐릭터(${charName})의 서술입니다. 상대 캐릭터의 지문이나 상태창에 여러 인물이 언급되더라도, 플레이어가 조종하는 주인공(유저)과 상대 AI 캐릭터를 절대 뒤바꾸지 마세요.`,
      `3. 아래 제공되는 [최근 대화 내역]의 화자 태그와 대사·상태창을 정확히 읽고, 사용자의 질문(상대 캐릭터의 현재 심리, 행동 이유, 공략 팁, 다음 인풋 추천 등)에 대해 메타 시점에서 명확하게 답변해 주세요.`,
      `4. 캐릭터로 빙의해 대사를 치지 말고, 관찰자/조언자 톤의 한국어로 답변하세요.`,
      `\n[최근 대화 내역]\n${recentChat || "(아직 대화 내역이 없습니다)"}`
    ].join("\n");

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
        appendGhostBubble("assistant", `⚠️ 호출 실패: ${errMsg}`);
      } else {
        const reply = data?.choices?.[0]?.message?.content?.trim() || "(응답이 비어 있습니다)";
        ghostHistory.push({ role: "assistant", content: reply });
        appendGhostBubble("assistant", reply);
      }
    } catch (err) {
      if (loadingEl) loadingEl.remove();
      appendGhostBubble("assistant", `⚠️ 네트워크 오류: ${err?.message || "연결 실패"}`);
    } finally {
      isRequesting = false;
    }
  }

  function openGhostSettingsModal() {
    const existing = document.getElementById("spindle-ghost-cfg-modal");
    if (existing) existing.remove();

    const cfg = loadCfg();
    const detectedKey = findOpenRouterApiKey();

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
        width:100%; max-width:360px; background:#1b1a24;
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

        <button id="sgh-cfg-save" type="button" style="
          width:100%; padding:11px 0; border-radius:11px; border:none;
          background:#8b5cf6; color:#fff; font-size:14px; font-weight:700; cursor:pointer;
        ">설정 저장</button>
      </div>
    `;

    document.documentElement.appendChild(modal);

    const modelInput = modal.querySelector("#sgh-model-input");
    const keyInput = modal.querySelector("#sgh-key-input");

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
      modal.remove();
    });

    modal.querySelector("#sgh-cfg-close").addEventListener("click", () => modal.remove());
    modal.addEventListener("click", (e) => {
      if (e.target === modal) modal.remove();
    });
  }

  function syncGhostInputVisuals() {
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

    if (textarea) {
      const wrapper = textarea.parentElement;
      if (isGhostActive) {
        if (!textarea.dataset.origPlaceholder) {
          textarea.dataset.origPlaceholder = textarea.placeholder || "메시지 입력...";
        }
        textarea.placeholder = "👻";
        if (wrapper) {
          wrapper.style.outline = "1.5px dashed #a78bfa";
          wrapper.style.backgroundColor = "rgba(139, 92, 246, 0.08)";
        }
      } else {
        if (textarea.dataset.origPlaceholder) {
          textarea.placeholder = textarea.dataset.origPlaceholder;
        }
        if (wrapper) {
          wrapper.style.outline = "";
          wrapper.style.backgroundColor = "";
        }
      }
    }

    if (ghostHistory.length > 0 || document.getElementById("spindle-ghost-panel")) {
      getOrCreateGhostPanel();
    }
  }

  function attachSendInterceptor() {
    if (document.body.dataset.spindleGhostIntercepted === "1") return;
    document.body.dataset.spindleGhostIntercepted = "1";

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
      if (now - lastInterceptAt < 400) return true;
      lastInterceptAt = now;

      const proto = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
      if (proto && proto.set) {
        proto.set.call(textarea, "");
      } else {
        textarea.value = "";
      }
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true }));

      sendGhostMessage(val);
      return true;
    };

    const isSendButtonTarget = (target) => {
      if (!target) return false;
      const textarea = getBottomTextarea();
      if (!textarea) return false;
      const tRect = textarea.getBoundingClientRect();

      const btn = target.closest("button, [role='button']");
      if (!btn) return false;
      const bRect = btn.getBoundingClientRect();

      const sameRow = Math.abs(bRect.top + bRect.height / 2 - (tRect.top + tRect.height / 2)) < 45;
      const onRightSide = bRect.left >= tRect.right - 15;
      return sameRow && onRightSide;
    };

    ["pointerdown", "touchstart", "touchend", "click"].forEach((evtType) => {
      document.addEventListener(
        evtType,
        (e) => {
          if (!isGhostActive) return;
          if (isSendButtonTarget(e.target)) {
            executeGhostSubmit(e);
          }
        },
        true
      );
    });

    document.addEventListener(
      "submit",
      (e) => {
        if (!isGhostActive) return;
        executeGhostSubmit(e);
      },
      true
    );
  }

  function injectIntoTopHeader() {
    attachSendInterceptor();
    if (document.getElementById("spindle-ghost-toggle-btn")) {
      syncGhostInputVisuals();
      return;
    }

    const hasChatInput = Boolean(getBottomTextarea());
    if (!hasChatInput) return;

    const topSvgs = Array.from(document.querySelectorAll("svg")).filter((svg) => {
      if (svg.closest("#spindle-ghost-toggle-btn") || svg.closest("#spindle-ghost-cfg-btn")) return false;
      const r = svg.getBoundingClientRect();
      return (
        r.width >= 12 &&
        r.width <= 32 &&
        r.height >= 12 &&
        r.height <= 32 &&
        r.top >= 0 &&
        r.top <= 110 &&
        r.left >= window.innerWidth * 0.45
      );
    });

    if (topSvgs.length < 2) return;

    topSvgs.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    const rightmostY = topSvgs[topSvgs.length - 1].getBoundingClientRect().top;

    const sameRowSvgs = topSvgs.filter(
      (svg) => Math.abs(svg.getBoundingClientRect().top - rightmostY) <= 16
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
    if (!parent || parent.getBoundingClientRect().height > 90) return;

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
        "flex-shrink: 0"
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
        "flex-shrink: 0"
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
      isGhostActive = !isGhostActive;
      syncGhostInputVisuals();
    });

    cfgBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openGhostSettingsModal();
    });

    parent.insertBefore(cfgBtn, iconBox);
    parent.insertBefore(ghostBtn, cfgBtn);
    syncGhostInputVisuals();
  }

  let timer = null;
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(injectIntoTopHeader, 200);
  });

  injectIntoTopHeader();
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("resize", () => {
    if (document.getElementById("spindle-ghost-panel")) {
      getOrCreateGhostPanel();
    }
  });
}
