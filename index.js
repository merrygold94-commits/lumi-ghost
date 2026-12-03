export function setup(ctx) {
  const GHOST_CFG_KEY = "spindle_ghost_mode_cfg_v1";

  const DEFAULT_CFG = {
    model: "google/gemini-2.5-flash",
    customApiKey: ""
  };

  let isGhostActive = false;
  let ghostHistory = [];
  let isRequesting = false;

  function loadCfg() {
    try {
      const raw = JSON.parse(localStorage.getItem(GHOST_CFG_KEY) || "null");
      return { ...DEFAULT_CFG, ...(raw || {}) };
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

  function collectRecentChatContext(maxMessages = 14) {
    const messages = [];
    const blocks = Array.from(
      document.querySelectorAll("[class*='message' i], [data-message-id], article")
    ).filter((el) => {
      if (el.closest("#spindle-ghost-thread")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 120 && r.height > 20;
    });

    const seenTexts = new Set();
    for (const el of blocks) {
      const clone = el.cloneNode(true);
      clone.querySelectorAll("button, nav, style, script, details").forEach((n) => n.remove());
      const txt = (clone.innerText || "").trim();
      if (!txt || txt.length < 4 || seenTexts.has(txt)) continue;
      seenTexts.add(txt);
      messages.push(txt);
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
    return "캐릭터";
  }

  function getOrCreateGhostThread() {
    let thread = document.getElementById("spindle-ghost-thread");
    if (thread) return thread;

    const scrollContainers = Array.from(document.querySelectorAll("main, div")).filter((el) => {
      const st = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return (
        (st.overflowY === "auto" || st.overflowY === "scroll") &&
        r.height > window.innerHeight * 0.35 &&
        r.width > 200
      );
    });

    const targetParent = scrollContainers[0] || document.body;

    thread = document.createElement("div");
    thread.id = "spindle-ghost-thread";
    thread.setAttribute(
      "style",
      [
        "width: 100%",
        "max-width: 760px",
        "margin: 14px auto 24px auto",
        "padding: 0 14px",
        "box-sizing: border-box",
        "display: flex",
        "flex-direction: column",
        "gap: 10px",
        "z-index: 50"
      ].join(";")
    );

    targetParent.appendChild(thread);
    return thread;
  }

  function escapeHtml(str) {
    return (str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "<br/>");
  }

  function appendGhostBubble(role, text, isTemp = false) {
    const thread = getOrCreateGhostThread();
    const bubble = document.createElement("div");
    if (isTemp) bubble.id = "spindle-ghost-loading";

    const isUser = role === "user";

    bubble.setAttribute(
      "style",
      [
        `align-self: ${isUser ? "flex-end" : "flex-start"}`,
        "max-width: 88%",
        `background: ${isUser ? "rgba(139, 92, 246, 0.14)" : "rgba(24, 22, 36, 0.88)"}`,
        `border: 1.5px dashed ${isUser ? "rgba(167, 139, 250, 0.7)" : "rgba(139, 92, 246, 0.55)"}`,
        "border-radius: 16px",
        "padding: 11px 14px",
        "color: #ede9fe",
        "font-size: 13.5px",
        "line-height: 1.55",
        "box-shadow: 0 6px 18px rgba(0, 0, 0, 0.25)",
        "word-break: break-word"
      ].join(";")
    );

    const headerTag = isUser
      ? `<div style="font-size:11px; font-weight:700; color:#c4b5fd; margin-bottom:4px;">👻 나</div>`
      : `<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:5px;">
           <span style="font-size:11px; font-weight:700; color:#a78bfa;">👻 고스트 AI</span>
           <button type="button" class="sgh-clear-btn" style="
             background:transparent; border:none; color:#9ca3af; font-size:11px; cursor:pointer; padding:0 2px;
           ">전체 비우기</button>
         </div>`;

    bubble.innerHTML = `${headerTag}<div>${escapeHtml(text)}</div>`;

    const clearBtn = bubble.querySelector(".sgh-clear-btn");
    if (clearBtn) {
      clearBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        ghostHistory = [];
        const t = document.getElementById("spindle-ghost-thread");
        if (t) t.remove();
      });
    }

    thread.appendChild(bubble);
    bubble.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return bubble;
  }

  async function sendGhostMessage(userPrompt) {
    if (!userPrompt.trim() || isRequesting) return;

    const apiKey = findOpenRouterApiKey();
    if (!apiKey) {
      appendGhostBubble(
        "assistant",
        "⚠️ OpenRouter API 키를 찾지 못했습니다. 상단 유령 버튼 옆 [⚙️] 아이콘을 눌러 API 키를 한 번 입력해 주세요."
      );
      return;
    }

    isRequesting = true;
    appendGhostBubble("user", userPrompt);
    ghostHistory.push({ role: "user", content: userPrompt });

    const loadingEl = appendGhostBubble("assistant", "분석 중...", true);

    const cfg = loadCfg();
    const charName = getCharacterName();
    const recentChat = collectRecentChatContext(14);

    const systemInstruction = [
      `당신은 현재 진행 중인 롤플레이 채팅을 밖에서 함께 지켜보는 '고스트 어시스턴트'입니다.`,
      `현재 상대 캐릭터 이름: ${charName}`,
      `아래 제공되는 [최근 대화 내역]을 참고하여 사용자의 질문(캐릭터의 현재 심리, 특정 행동의 이유, 공략 팁, 향후 전개 방향 등)에 대해 메타 시점에서 명확하고 흥미롭게 분석해 답변해 주세요.`,
      `주의: 캐릭터로 빙의해 대사를 치지 말고, 관찰자/조언자 톤의 한국어로 답변하세요.`,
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
          model: cfg.model || "google/gemini-2.5-flash",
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
          <input id="sgh-model-input" type="text" value="${cfg.model}" placeholder="예: google/gemini-2.5-flash" style="
            width:100%; box-sizing:border-box; background:#121118; border:1px solid #374151;
            border-radius:10px; padding:10px 12px; color:#fff; font-size:13px; outline:none;
          " />
          <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:8px;">
            <button type="button" class="sgh-preset-model" data-m="google/gemini-2.5-flash" style="
              background:#262436; border:1px solid #3f3d56; border-radius:7px; color:#ddd6fe; font-size:11px; padding:4px 8px; cursor:pointer;
            ">gemini-2.5-flash (초저가)</button>
            <button type="button" class="sgh-preset-model" data-m="google/gemma-3-27b-it:free" style="
              background:#262436; border:1px solid #3f3d56; border-radius:7px; color:#6ee7b7; font-size:11px; padding:4px 8px; cursor:pointer;
            ">gemma-3-27b:free (무료)</button>
            <button type="button" class="sgh-preset-model" data-m="google/gemini-3-flash-preview" style="
              background:#262436; border:1px solid #3f3d56; border-radius:7px; color:#ddd6fe; font-size:11px; padding:4px 8px; cursor:pointer;
            ">gemini-3-flash</button>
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
        model: modelInput.value.trim() || "google/gemini-2.5-flash",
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
    const textareas = Array.from(document.querySelectorAll("textarea")).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 120 && r.height > 0 && r.top > window.innerHeight * 0.4;
    });
    const textarea = textareas[textareas.length - 1];
    const ghostBtn = document.getElementById("spindle-ghost-toggle-btn");
    const cfgBtn = document.getElementById("spindle-ghost-cfg-btn");

    if (ghostBtn) {
      ghostBtn.style.background = isGhostActive ? "rgba(139, 92, 246, 0.32)" : "transparent";
      ghostBtn.style.border = isGhostActive ? "1px dashed #a78bfa" : "1px solid transparent";
      ghostBtn.style.color = isGhostActive ? "#ddd6fe" : "currentColor";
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
  }

  function attachSendInterceptor() {
    if (document.body.dataset.spindleGhostIntercepted === "1") return;
    document.body.dataset.spindleGhostIntercepted = "1";

    const handleIntercept = (e) => {
      if (!isGhostActive) return;

      const textareas = Array.from(document.querySelectorAll("textarea")).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 120 && r.height > 0 && r.top > window.innerHeight * 0.4;
      });
      const textarea = textareas[textareas.length - 1];
      if (!textarea) return;

      const val = (textarea.value || "").trim();
      if (!val) return;

      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const proto = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
      if (proto && proto.set) {
        proto.set.call(textarea, "");
      } else {
        textarea.value = "";
      }
      textarea.dispatchEvent(new Event("input", { bubbles: true }));

      sendGhostMessage(val);
    };

    document.addEventListener(
      "click",
      (e) => {
        if (!isGhostActive) return;
        const btn = e.target?.closest("button");
        if (!btn) return;
        const r = btn.getBoundingClientRect();
        if (r.top > window.innerHeight * 0.55 && r.left > window.innerWidth * 0.72) {
          handleIntercept(e);
        }
      },
      true
    );

    document.addEventListener(
      "keydown",
      (e) => {
        if (!isGhostActive) return;
        if (e.key === "Enter" && !e.shiftKey && e.target?.tagName === "TEXTAREA") {
          handleIntercept(e);
        }
      },
      true
    );
  }

  // 우측 상단 3개 아이콘의 가로 flex 헤더 바를 찾아 맨 왼쪽 아이콘 바로 앞에 직접 삽입
  function injectIntoTopHeader() {
    attachSendInterceptor();
    if (document.getElementById("spindle-ghost-toggle-btn")) {
      syncGhostInputVisuals();
      return;
    }

    // 채팅 입력창이 있는 채팅방 화면에서만 실행
    const hasChatInput = Array.from(document.querySelectorAll("textarea")).some((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 120 && r.height > 0 && r.top > window.innerHeight * 0.4;
    });
    if (!hasChatInput) return;

    // 상단(Y: 0~110px) 우측 절반에 있는 모든 작은 아이콘 버튼/클릭 요소 수집
    const topIcons = Array.from(document.querySelectorAll("button, [role='button']")).filter((el) => {
      if (el.id === "spindle-ghost-toggle-btn" || el.id === "spindle-ghost-cfg-btn") return false;
      const r = el.getBoundingClientRect();
      return (
        r.width >= 18 &&
        r.width <= 56 &&
        r.height >= 18 &&
        r.height <= 56 &&
        r.top >= 0 &&
        r.top <= 110 &&
        r.left >= window.innerWidth * 0.45 &&
        el.querySelector("svg")
      );
    });

    if (topIcons.length < 2) return;

    // 같은 가로줄(Y좌표 차이 14px 이내)에 모여 있는 아이콘 그룹 찾기
    topIcons.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    const rightmost = topIcons[topIcons.length - 1];
    const rightY = rightmost.getBoundingClientRect().top;

    const sameRowIcons = topIcons.filter(
      (el) => Math.abs(el.getBoundingClientRect().top - rightY) <= 14
    );
    if (sameRowIcons.length < 2) return;

    // 우측 상단 3개 아이콘 중 맨 왼쪽 아이콘 선택
    const leftmostIcon = sameRowIcons[0];

    // 맨 왼쪽 아이콘의 부모 중 '높이 80px 이하의 가로 정렬(flex-row) 컨테이너'만 안전하게 탐색
    let targetChild = leftmostIcon;
    let headerRow = leftmostIcon.parentElement;

    for (let depth = 0; depth < 3 && headerRow; depth++) {
      const st = window.getComputedStyle(headerRow);
      const hr = headerRow.getBoundingClientRect();
      const isRowFlex =
        (st.display === "flex" || st.display === "inline-flex") &&
        st.flexDirection !== "column" &&
        hr.height > 0 &&
        hr.height <= 80;

      if (isRowFlex && headerRow.children.length >= 2) {
        break;
      }
      targetChild = headerRow;
      headerRow = headerRow.parentElement;
    }

    if (!headerRow || headerRow.getBoundingClientRect().height > 80) return;

    const ghostBtn = document.createElement("button");
    ghostBtn.id = "spindle-ghost-toggle-btn";
    ghostBtn.type = "button";
    ghostBtn.title = "고스트 모드 전환";
    ghostBtn.className = leftmostIcon.className;
    ghostBtn.style.cssText = leftmostIcon.style.cssText;
    ghostBtn.style.display = "inline-flex";
    ghostBtn.style.alignItems = "center";
    ghostBtn.style.justifyContent = "center";
    ghostBtn.style.borderRadius = "8px";
    ghostBtn.style.flexShrink = "0";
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
    cfgBtn.className = leftmostIcon.className;
    cfgBtn.style.cssText = leftmostIcon.style.cssText;
    cfgBtn.style.display = "none";
    cfgBtn.style.alignItems = "center";
    cfgBtn.style.justifyContent = "center";
    cfgBtn.style.borderRadius = "8px";
    cfgBtn.style.color = "#c4b5fd";
    cfgBtn.style.flexShrink = "0";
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

    headerRow.insertBefore(cfgBtn, targetChild);
    headerRow.insertBefore(ghostBtn, cfgBtn);
    syncGhostInputVisuals();
  }

  let timer = null;
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(injectIntoTopHeader, 200);
  });

  injectIntoTopHeader();
  observer.observe(document.body, { childList: true, subtree: true });
}
