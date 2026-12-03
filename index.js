export function setup(ctx) {
  if (typeof window.__spindleGhostCleanup === "function") {
    try {
      window.__spindleGhostCleanup();
    } catch (_) {}
  }

  const GHOST_CFG_KEY = "spindle_ghost_mode_cfg_v1";
  const GHOST_HIST_PREFIX = "spindle_ghost_hist_v1_";
  const GHOST_NOTE_PREFIX = "spindle_ghost_note_v1_";
  const GHOST_CAPTURED_SYS_PREFIX = "spindle_ghost_sys_v1_";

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

  function getRoomCapturedSysKey(roomKey) {
    return (roomKey || getCurrentRoomKey()).replace(GHOST_HIST_PREFIX, GHOST_CAPTURED_SYS_PREFIX);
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

  function loadCapturedSystemPrompt(roomKey) {
    try {
      return localStorage.getItem(getRoomCapturedSysKey(roomKey)) || "";
    } catch (_) {
      return "";
    }
  }

  function saveCapturedSystemPrompt(roomKey, sysText) {
    if (!roomKey || !sysText || sysText.length < 15) return;
    try {
      const prev = loadCapturedSystemPrompt(roomKey);
      if (prev && prev.includes(sysText.slice(0, 100))) return;
      const combined = prev ? `${prev}\n\n${sysText}` : sysText;
      localStorage.setItem(getRoomCapturedSysKey(roomKey), combined.slice(0, 14000));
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
      if (el.closest("#spindle-ghost-panel") || el.closest("#spindle-ghost-cfg-modal")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 120 && r.height > 0 && r.top > window.innerHeight * 0.35;
    });
    return textareas[textareas.length - 1] || null;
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

  function syncRoomHistoryIfChanged() {
    const currentKey = getCurrentRoomKey();
    if (currentKey === activeRoomKey) return false;

    activeRoomKey = currentKey;
    ghostHistory = loadRoomHistory(activeRoomKey);
    renderAllGhostHistory();
    return true;
  }

  async function runStorageDiagnostics(charName) {
    const lines = [];
    lines.push(`[진단 리포트 — 대상: ${charName}]`);
    lines.push(`URL: ${window.location.pathname}${window.location.search}${window.location.hash}`);

    try {
      if (ctx && typeof ctx === "object") {
        const ctxKeys = Object.keys(ctx);
        lines.push(`\n1) ctx keys (${ctxKeys.length}): ${ctxKeys.join(", ") || "없음"}`);
        for (const k of ctxKeys) {
          const val = ctx[k];
          if (val && typeof val === "object") {
            lines.push(`  - ctx.${k}: ${Object.keys(val).slice(0, 15).join(", ")}`);
          } else {
            lines.push(`  - ctx.${k}: (${typeof val})`);
          }
        }
      } else {
        lines.push(`\n1) ctx: ${typeof ctx}`);
      }
    } catch (e) {
      lines.push(`\n1) ctx 오류: ${e?.message}`);
    }

    try {
      const winKeys = Object.keys(window).filter((k) =>
        /spindle|lumi|loom|weaver|store|state|db|chat|char|persona|zustand|pinia|redux/i.test(k)
      );
      lines.push(`\n2) window 관련 키: ${winKeys.join(", ") || "없음"}`);
    } catch (_) {}

    try {
      const lsLines = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || k.startsWith("spindle_ghost_")) continue;
        if (/key|token|secret|auth/i.test(k)) {
          lsLines.push(`  - ${k}: (보안 마스킹)`);
          continue;
        }
        const v = localStorage.getItem(k) || "";
        let preview = `len=${v.length}`;
        if (v.startsWith("{")) {
          try {
            const p = JSON.parse(v);
            preview += ` keys=[${Object.keys(p).slice(0, 10).join(",")}]`;
          } catch (_) {}
        } else if (v.startsWith("[")) {
          try {
            const arr = JSON.parse(v);
            const firstKeys = arr[0] && typeof arr[0] === "object" ? Object.keys(arr[0]).slice(0, 8).join(",") : "";
            preview += ` arr(${arr.length}) firstKeys=[${firstKeys}]`;
          } catch (_) {}
        }
        lsLines.push(`  - ${k}: ${preview}`);
      }
      lines.push(`\n3) localStorage (${lsLines.length}개):\n${lsLines.join("\n") || "  없음"}`);
    } catch (_) {}

    try {
      const ssKeys = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k) ssKeys.push(`${k}(len=${(sessionStorage.getItem(k) || "").length})`);
      }
      lines.push(`\n4) sessionStorage: ${ssKeys.join(", ") || "없음"}`);
    } catch (_) {}

    try {
      if (window.indexedDB && typeof window.indexedDB.databases === "function") {
        const dbs = await window.indexedDB.databases();
        if (!dbs || dbs.length === 0) {
          lines.push(`\n5) IndexedDB: 조회된 DB 없음`);
        } else {
          const dbLines = [];
          for (const dbInfo of dbs) {
            if (!dbInfo?.name) continue;
            await new Promise((resolve) => {
              const req = window.indexedDB.open(dbInfo.name);
              req.onerror = () => {
                dbLines.push(`  - DB[${dbInfo.name}]: 열기 실패`);
                resolve();
              };
              req.onsuccess = () => {
                const db = req.result;
                const stores = Array.from(db.objectStoreNames || []);
                if (stores.length === 0) {
                  dbLines.push(`  - DB[${dbInfo.name}]: 스토어 없음`);
                  db.close();
                  resolve();
                  return;
                }
                try {
                  const tx = db.transaction(stores, "readonly");
                  tx.oncomplete = () => {
                    db.close();
                    resolve();
                  };
                  tx.onerror = () => {
                    db.close();
                    resolve();
                  };
                  for (const sName of stores) {
                    const st = tx.objectStore(sName);
                    const countReq = st.count();
                    const allReq = st.getAll(null, 2);
                    allReq.onsuccess = () => {
                      const sample = Array.isArray(allReq.result) ? allReq.result[0] : null;
                      const sampleKeys =
                        sample && typeof sample === "object"
                          ? Object.keys(sample).slice(0, 12).join(",")
                          : typeof sample;
                      dbLines.push(
                        `  - DB[${dbInfo.name}].${sName} (count=${countReq.result ?? "?"}): keys=[${sampleKeys || "empty"}]`
                      );
                    };
                  }
                } catch (err) {
                  dbLines.push(`  - DB[${dbInfo.name}]: 트랜잭션 오류(${err?.message})`);
                  db.close();
                  resolve();
                }
              };
            });
          }
          lines.push(`\n5) IndexedDB (${dbs.length}개):\n${dbLines.join("\n")}`);
        }
      } else {
        lines.push(`\n5) IndexedDB.databases(): 미지원 환경`);
      }
    } catch (e) {
      lines.push(`\n5) IndexedDB 오류: ${e?.message}`);
    }

    return lines.join("\n");
  }

  function extractPromptFieldsFromPayload(dataObj, charName) {
    const found = [];
    const seen = new Set();

    const walk = (node, depth = 0, parentKey = "") => {
      if (!node || typeof node !== "object" || depth > 5) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 50); i++) {
          walk(node[i], depth + 1, parentKey);
        }
        return;
      }

      const objName = (node.name || node.title || node.char_name || node.characterName || "").toString().trim();
      const isMatchingChar = charName && charName !== "현재 채팅방" && objName === charName;

      for (const [k, v] of Object.entries(node)) {
        const lk = k.toLowerCase();
        if (/summary|summarize|memory|memories|messages|history|logs|embedding|avatar|image|thumbnail/i.test(lk)) {
          continue;
        }
        if (typeof v === "string") {
          const clean = v.trim();
          if (clean.length < 10 || clean.length > 8000) continue;
          if (/api|key|token|model|url|endpoint|theme|css|html|id|uuid|date|time|version/i.test(lk)) continue;

          if (
            isMatchingChar ||
            /persona|user_prompt|user_description|user_info|player_profile|user_persona|system_prompt|char_persona|character_prompt|personality|scenario|world_info|description|char_setting|character_info|prompt|background|appearance|traits/i.test(lk) ||
            /persona|character|char/i.test(parentKey)
          ) {
            const label = objName ? `${objName} - ${k}` : k;
            const sig = `${label}:${clean.slice(0, 80)}`;
            if (!seen.has(sig)) {
              seen.add(sig);
              found.push(`[${label}]\n${clean}`);
            }
          }
        } else if (v && typeof v === "object") {
          walk(v, depth + 1, lk);
        }
      }
    };

    walk(dataObj, 0, "");
    return found.join("\n\n");
  }

  function captureRequestBody(url, bodyStr) {
    if (!bodyStr || bodyStr.includes("SPINDLE_GHOST_ASSISTANT_TAG")) return;
    try {
      if (/chat\/completions|generateContent|messages|openrouter|generativelanguage|anthropic|openai/i.test(url)) {
        const payload = JSON.parse(bodyStr);
        const sysParts = [];
        if (Array.isArray(payload.messages)) {
          for (const m of payload.messages) {
            if (m && (m.role === "system" || m.role === "developer") && typeof m.content === "string") {
              sysParts.push(m.content);
            }
          }
        }
        if (typeof payload.system === "string") sysParts.push(payload.system);
        if (Array.isArray(payload.systemInstruction?.parts)) {
          for (const p of payload.systemInstruction.parts) {
            if (typeof p?.text === "string") sysParts.push(p.text);
          }
        }
        if (sysParts.length > 0) {
          saveCapturedSystemPrompt(getCurrentRoomKey(), sysParts.join("\n\n"));
        }
      }
    } catch (_) {}
  }

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const [resource, config] = args;
    const url = typeof resource === "string" ? resource : resource?.url || "";
    const bodyStr = typeof config?.body === "string" ? config.body : "";
    const isGhostReq = bodyStr.includes("SPINDLE_GHOST_ASSISTANT_TAG");

    if (!isGhostReq && bodyStr) {
      captureRequestBody(url, bodyStr);
    }

    const response = await origFetch.apply(this, args);

    try {
      if (!isGhostReq && response && response.ok) {
        const ct = response.headers?.get("content-type") || "";
        if (ct.includes("application/json")) {
          response
            .clone()
            .json()
            .then((jsonData) => {
              const charName = detectCharacterNameFromHeader();
              const extracted = extractPromptFieldsFromPayload(jsonData, charName);
              if (extracted) {
                saveCapturedSystemPrompt(getCurrentRoomKey(), extracted);
              }
            })
            .catch(() => {});
        }
      }
    } catch (_) {}

    return response;
  };

  async function extractCharacterAndPersonaInfo(charName, roomKey) {
    const charChunks = [];
    const personaChunks = [];
    const seen = new Set();

    const pushUnique = (targetArr, label, val) => {
      if (typeof val !== "string") return;
      const clean = val.trim();
      if (clean.length < 8 || clean.length > 8000) return;
      const sig = `${label}:${clean.slice(0, 90)}`;
      if (seen.has(sig)) return;
      seen.add(sig);
      targetArr.push(`[${label}]\n${clean}`);
    };

    const inspectObject = (obj, depth = 0, parentKey = "") => {
      if (!obj || typeof obj !== "object" || depth > 5) return;

      if (Array.isArray(obj)) {
        for (let i = 0; i < Math.min(obj.length, 60); i++) {
          inspectObject(obj[i], depth + 1, parentKey);
        }
        return;
      }

      const objName = (obj.name || obj.title || obj.char_name || obj.characterName || "").toString().trim();
      const isMatchingChar = charName && charName !== "현재 채팅방" && objName === charName;
      const isActivePersona =
        (/persona/i.test(parentKey) || obj.type === "persona" || obj.isPersona === true) &&
        (obj.isActive === true || obj.active === true || obj.selected === true || !("isActive" in obj));

      for (const [k, v] of Object.entries(obj)) {
        const lk = k.toLowerCase();
        if (/summary|summarize|memory|memories|messages|history|logs|embedding|avatar|image|thumbnail/i.test(lk)) {
          continue;
        }

        if (typeof v === "string") {
          if (
            isActivePersona ||
            /persona|user_prompt|user_description|user_info|player_profile|user_persona|userbio/i.test(lk)
          ) {
            if (!/api|key|token|model|url|id|uuid|date|time|version/i.test(lk)) {
              pushUnique(personaChunks, objName ? `페르소나(${objName}) - ${k}` : k, v);
            }
          } else if (
            isMatchingChar ||
            /system_prompt|char_persona|character_prompt|personality|scenario|world_info|first_mes|description|char_setting|character_info|prompt|background|appearance|traits/i.test(lk)
          ) {
            if (!/api|key|token|model|url|endpoint|theme|css|html|id|uuid|date|time|version/i.test(lk)) {
              pushUnique(charChunks, objName ? `${objName} - ${k}` : k, v);
            }
          }
        } else if (v && typeof v === "object") {
          inspectObject(v, depth + 1, lk);
        }
      }
    };

    const manualNote = loadRoomNote(roomKey);
    if (manualNote) {
      pushUnique(charChunks, "사용자 지정 캐릭터·페르소나 프롬프트", manualNote);
    }

    const capturedSys = loadCapturedSystemPrompt(roomKey);
    if (capturedSys) {
      pushUnique(charChunks, "루미버스 캐릭터·페르소나 데이터", capturedSys);
    }

    try {
      if (ctx && typeof ctx === "object") {
        inspectObject(ctx, 0, "ctx");
      }
    } catch (_) {}

    for (const store of [localStorage, sessionStorage]) {
      try {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i);
          if (!k || k.startsWith("spindle_ghost_") || /api|key|token|cache|summary/i.test(k)) continue;
          const raw = store.getItem(k);
          if (!raw || raw.length < 8) continue;

          if (raw.startsWith("{") || raw.startsWith("[")) {
            try {
              inspectObject(JSON.parse(raw), 0, k.toLowerCase());
            } catch (_) {}
          } else if (/persona/i.test(k)) {
            pushUnique(personaChunks, k, raw);
          } else if (charName && raw.includes(charName) && /character|char|prompt|scenario/i.test(k)) {
            pushUnique(charChunks, k, raw);
          }
        }
      } catch (_) {}
    }

    return {
      characterPromptText: charChunks.join("\n\n").slice(0, 9500),
      personaPromptText: personaChunks.join("\n\n").slice(0, 4000)
    };
  }

  function getPanelBottomPx() {
    const viewH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    const textarea = getBottomTextarea();
    if (!textarea) return 115;

    const tRect = textarea.getBoundingClientRect();
    let dockTop = tRect.top;
    let parent = textarea.parentElement;

    for (let i = 0; i < 4 && parent; i++) {
      const pr = parent.getBoundingClientRect();
      if (pr.height >= 60 && pr.height <= 230 && pr.top <= dockTop) {
        dockTop = pr.top;
      }
      parent = parent.parentElement;
    }

    const bottomFromViewport = Math.max(70, Math.round(viewH - dockTop + 8));
    return Math.min(bottomFromViewport, Math.round(viewH * 0.55));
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
      thread.innerHTML = `<div id="sgh-empty-hint" style="font-size:12px; color:#9ca3af; text-align:center; padding:8px 0;">${escapeHtml(charName)} 전용 고스트 모드입니다. 아래 입력창에 질문을 입력해 보세요.</div>`;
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

    const viewH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    const bottomOffset = getPanelBottomPx();
    const maxH = Math.max(120, Math.min(Math.round(viewH * 0.46), viewH - bottomOffset - 68));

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

    // '/진단' 입력 시 ghostHistory에도 영구 기록하여 절대 사라지지 않게 유지 + 클립보드 자동 복사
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
    const recentChat = collectRecentChatContext(14);
    const { characterPromptText, personaPromptText } = await extractCharacterAndPersonaInfo(charName, targetRoomKey);

    const promptSections = [
      `[SPINDLE_GHOST_ASSISTANT_TAG] 당신은 현재 진행 중인 롤플레이 채팅을 밖에서 함께 지켜보는 '고스트 어시스턴트'입니다.`,
      `[역할 구분 핵심 규칙 — 절대 혼동 금지]`,
      `1. 지금 당신에게 질문하는 사람(사용자)은 '[유저(플레이어) 발화]'를 직접 조종하는 플레이어입니다.`,
      `2. '[상대 캐릭터(AI) 발화]'는 AI가 연기하는 상대방 캐릭터(${charName})의 서술입니다. 상대 캐릭터의 지문이나 상태창에 여러 인물이 언급되더라도, 플레이어가 조종하는 주인공(유저)과 상대 AI 캐릭터를 절대 뒤바꾸지 마세요.`,
      `3. 아래 제공되는 [캐릭터 설정 / 프롬프트], [유저 페르소나 설정], [최근 대화 내역]을 종합해 사용자의 질문에 대해 메타 시점에서 명확하게 답변해 주세요.`,
      `4. 캐릭터로 빙의해 대사를 치지 말고, 관찰자/조언자 톤의 한국어로 답변하세요.`
    ];

    if (characterPromptText) {
      promptSections.push(`\n[캐릭터 설정 / 프롬프트]\n${characterPromptText}`);
    }
    if (personaPromptText) {
      promptSections.push(`\n[유저 페르소나 설정]\n${personaPromptText}`);
    }
    promptSections.push(`\n[최근 대화 내역]\n${recentChat || "(아직 대화 내역이 없습니다)"}`);

    const systemInstruction = promptSections.join("\n");

    try {
      const res = await origFetch("https://openrouter.ai/api/v1/chat/completions", {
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
    const { characterPromptText, personaPromptText } = await extractCharacterAndPersonaInfo(charName, activeRoomKey);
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
            ${escapeHtml(charName)} 방 캐릭터/페르소나 프롬프트
            ${hasAutoData ? "<span style='color:#34d399; font-weight:400;'>(연동 완료)</span>" : "<span style='color:#fbbf24; font-weight:400;'>(추가 메모 가능)</span>"}
          </div>
          <textarea id="sgh-note-input" rows="4" placeholder="추가로 강조할 설정이 있으면 입력하세요." style="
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

    if (textarea) {
      const wrapper = textarea.parentElement;
      if (isGhostActive) {
        if (!textarea.dataset.origPlaceholder) {
          textarea.dataset.origPlaceholder = textarea.placeholder || "메시지 입력...";
        }
        if (textarea.placeholder !== "👻") {
          textarea.placeholder = "👻";
        }
        if (wrapper) {
          wrapper.style.outline = "1.5px dashed #a78bfa";
          wrapper.style.backgroundColor = "rgba(139, 92, 246, 0.08)";
        }
      } else {
        if (textarea.dataset.origPlaceholder && textarea.placeholder === "👻") {
          textarea.placeholder = textarea.dataset.origPlaceholder;
        }
        if (wrapper) {
          wrapper.style.outline = "";
          wrapper.style.backgroundColor = "";
        }
      }
    }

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
    const existingBtn = document.getElementById("spindle-ghost-toggle-btn");
    if (existingBtn) {
      const er = existingBtn.getBoundingClientRect();
      const parentTxt = (existingBtn.parentElement?.innerText || "").trim();
      const isInsideDrawerTabs = /배경화면|정규식|테마|확장/.test(parentTxt);
      const isInsideMessage = Boolean(existingBtn.closest("article, [data-message-id], [class*='message' i]"));
      if (!isInsideDrawerTabs && !isInsideMessage && er.top >= 0 && er.top <= 58) {
        syncGhostUI();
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
    timer = setTimeout(injectIntoTopHeader, 200);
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
    observer.disconnect();
    window.fetch = origFetch;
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
