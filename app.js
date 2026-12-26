(() => {
  "use strict";

  const STORAGE_KEY = "labor_edu_quiz_state_v1";
  const BANK_META = window.BANK_META && typeof window.BANK_META === "object" ? window.BANK_META : {};
  const BANK = Array.isArray(window.QUESTION_BANK) ? window.QUESTION_BANK : [];
  const DUPLICATE_MAP =
    window.DUPLICATE_MAP && typeof window.DUPLICATE_MAP === "object" ? window.DUPLICATE_MAP : {};
  const QUESTION_MAP = new Map(BANK.map((q) => [q.id, q]));

  const TYPE_META = {
    single: { label: "单选题", short: "单选", cls: "" },
    multi: { label: "多选题", short: "多选", cls: "is-multi" },
    judge: { label: "判断题", short: "判断", cls: "is-judge" },
    blank: { label: "填空题", short: "填空", cls: "is-blank" },
  };
  const TYPE_ORDER = ["single", "multi", "judge", "blank"];
  const BLANK_SEP = " || ";

  const UNIT_META = {
    1: { short: "习题1", name: "习题1 · 身心健康", fullName: "职业健康与医学生身心健康" },
    2: { short: "习题2", name: "习题2 · 安全伦理与能力", fullName: "劳动安全、医学伦理与职业能力" },
    3: { short: "习题3", name: "习题3 · 能力法律与劳动观", fullName: "医学职业能力、法律保障与劳动观" },
    4: { short: "习题4", name: "习题4 · 劳动与医学发展", fullName: "劳动与医学发展" },
  };

  function getTypeMeta(type) {
    return TYPE_META[type] || TYPE_META.single;
  }

  function renderTypeTagHtml(type, useLong = false) {
    const m = getTypeMeta(type);
    return `<span class="q-type-tag ${m.cls}">${useLong ? m.label : m.short}</span>`;
  }

  function renderUnitBadgeHtml(q) {
    const u = UNIT_META[q.unit];
    if (!u) return "";
    const title = `${u.fullName} · ${q.sourceLabel || ""}`;
    return `<span class="unit-badge" title="${escapeHtml(title)}">${escapeHtml(q.sourceLabel || u.short)}</span>`;
  }

  function normalizeBlankText(str) {
    return String(str ?? "")
      .replace(/[\s\(\)（）\[\]【】《》\.,，。、；;：:？\?！!“”‘’"'·\-—_]+/g, "")
      .toLowerCase();
  }

  function splitBlankValue(val) {
    if (Array.isArray(val)) return val.map((v) => String(v ?? "").trim());
    const raw = String(val ?? "");
    if (!raw) return [];
    return raw.split(BLANK_SEP).map((v) => v.trim());
  }

  function gradeBlankAnswer(q, userValues) {
    const blanks = Array.isArray(q.blanks) ? q.blanks : [];
    const aliasGroups =
      Array.isArray(q.blankAliases) && q.blankAliases.length === blanks.length
        ? q.blankAliases
        : blanks.map((b) => [b]);
    const normInputs = blanks.map((_, idx) => normalizeBlankText(userValues[idx] || ""));
    const normAliasSets = aliasGroups.map(
      (grp) => new Set(grp.map((a) => normalizeBlankText(a)).filter(Boolean))
    );

    if (q.unorderedBlanks && blanks.length > 1) {
      const usedSlots = new Set();
      const slotResults = normInputs.map((inp) => {
        if (!inp) return false;
        for (let j = 0; j < normAliasSets.length; j++) {
          if (!usedSlots.has(j) && normAliasSets[j].has(inp)) {
            usedSlots.add(j);
            return true;
          }
        }
        return false;
      });
      return {
        correct: slotResults.length === blanks.length && slotResults.every(Boolean),
        slotResults,
      };
    }

    const slotResults = normInputs.map((inp, idx) => Boolean(inp) && normAliasSets[idx].has(inp));
    return {
      correct: slotResults.length === blanks.length && slotResults.every(Boolean),
      slotResults,
    };
  }

  function formatBlankDisplay(q, val) {
    if (!val || val === "（未作答）") return "（未作答）";
    const parts =
      val === q.answer && Array.isArray(q.blanks) && q.blanks.length > 0
        ? q.blanks.map((b) => String(b ?? "").trim())
        : splitBlankValue(val);
    if (parts.length === 0 || parts.every((p) => !p)) return "（未作答）";
    if ((q.blanks || []).length <= 1) return parts[0] || "（未作答）";
    return parts.map((p, idx) => `第${idx + 1}空：${p || "（空）"}`).join("； ");
  }

  const DEFAULT_STATE = {
    version: 1,
    updatedAt: 0,
    settings: {
      mode: "unseen", // 'unseen' | 'wrong' | 'all'
      unitFilter: "all", // 'all' | '1' | '2' | '3' | '4'
      typeFilter: "all", // 'all' | 'single' | 'multi' | 'judge' | 'blank'
      order: "seq", // 'seq' | 'random'
      shuffleOptions: false,
      autoSubmitSingle: true,
      wrongRemovePolicy: "1", // '1' | '2' | 'manual'
      theme: "light",
      ankiDeck: "activeWrong", // 'activeWrong' | 'everWrong' | 'all'
      ankiUnitFilter: "all", // 'all' | '1' | '2' | '3' | '4'
      ankiTypeFilter: "all", // 'all' | 'single' | 'multi' | 'judge' | 'blank'
      ankiOrder: "smart", // 'smart' | 'random'
      ankiShowOptions: true,
      ankiAutoMasterEasy: true,
    },
    records: {},
    recentLog: [],
    sessions: [],
    activeSessionId: null,
    srs: {},
    ankiStats: {
      todayDate: "",
      todayCount: 0,
      totalReviews: 0,
    },
  };

  // 运行时会话态
  let state = cloneDefaultState();
  let activeView = "practice";
  let queue = [];
  let currentQid = null;
  let singlePracticeMode = false; // 从错题本/题库单题跳转练习
  let selectedKeys = new Set();
  let blankInputValues = [];
  let submittedThisTurn = false;
  let lastTurnResult = null;
  let mobileDetailOpen = false;
  let randomSeedCache = [];
  let reviewCursor = null; // null=正常刷题态；数字=正在回看 state.recentLog[reviewCursor]
  let practiceOptionTurnSeq = 0;
  let practiceDisplayOptCache = { qid: null, turnSeq: -1, shuffled: false, options: [] };
  let initialMigrationCount = 0;
  let loadFailed = false;

  // Anki 闪卡运行时态
  let ankiCurrentQid = null;
  let ankiRevealed = false;
  let ankiGuessChoice = null;
  let ankiCramAhead = false;
  let ankiUndoStack = [];
  let ankiRandomSeedCache = [];
  let ankiOptionTurnSeq = 0;
  let ankiDisplayOptCache = { qid: null, turnSeq: -1, shuffled: false, options: [] };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function cloneDefaultState() {
    return JSON.parse(JSON.stringify(DEFAULT_STATE));
  }

  function translateChoice(choiceStr, dupInfo) {
    if (!choiceStr || !dupInfo) return choiceStr || "";
    if (!/^[A-Za-z]+$/.test(choiceStr)) return choiceStr;
    const mapped = [];
    for (const ch of choiceStr.toUpperCase()) {
      const targetCh = dupInfo.keyMap ? dupInfo.keyMap[ch] : null;
      if (!targetCh) {
        const rawText = (dupInfo.rawOptions && dupInfo.rawOptions[ch]) || "";
        return `原${dupInfo.dupLabel || dupInfo.dupNum}${ch}(${rawText})`;
      }
      mapped.push(targetCh);
    }
    return Array.from(new Set(mapped)).sort().join("");
  }

  function createEmptyRecord() {
    return {
      attempts: 0,
      correctCount: 0,
      wrongCount: 0,
      inWrongBook: false,
      everWrong: false,
      correctStreak: 0,
      lastChosen: "",
      lastCorrect: false,
      lastAnsweredAt: 0,
      wrongChoices: {},
      history: [],
      note: "",
    };
  }

  function recomputeRecordFromHistory(rec) {
    const hist = Array.isArray(rec.history) ? rec.history : [];
    hist.sort((a, b) => (a.at || 0) - (b.at || 0));
    rec.history = hist;
    rec.attempts = hist.length;
    rec.correctCount = 0;
    rec.wrongCount = 0;
    rec.wrongChoices = {};
    rec.everWrong = Boolean(rec.everWrong);

    let streak = 0;
    for (const h of hist) {
      if (h.correct) {
        rec.correctCount += 1;
        streak += 1;
      } else {
        rec.wrongCount += 1;
        rec.everWrong = true;
        streak = 0;
        if (h.chosen) {
          rec.wrongChoices[h.chosen] = (rec.wrongChoices[h.chosen] || 0) + 1;
        }
      }
    }
    rec.correctStreak = streak;
    if (hist.length > 0) {
      const last = hist[hist.length - 1];
      rec.lastChosen = last.chosen || "";
      rec.lastCorrect = Boolean(last.correct);
      rec.lastAnsweredAt = last.at || 0;
    }
  }

  function migrateDuplicateRecords(targetState) {
    if (!targetState || typeof targetState.records !== "object") return 0;
    let migrated = 0;

    for (const dupId of Object.keys(targetState.records)) {
      const dupInfo = DUPLICATE_MAP[dupId];
      if (!dupInfo) continue;

      const dupRec = targetState.records[dupId];
      const targetId = dupInfo.target;
      if (!targetId || !QUESTION_MAP.has(targetId)) continue;

      if (!targetState.records[targetId]) {
        targetState.records[targetId] = createEmptyRecord();
      }
      const canonRec = targetState.records[targetId];

      const dupHist =
        Array.isArray(dupRec.history) && dupRec.history.length > 0
          ? dupRec.history
          : dupRec.attempts > 0
            ? [
                {
                  chosen: dupRec.lastChosen || "",
                  correct: Boolean(dupRec.lastCorrect),
                  at: dupRec.lastAnsweredAt || 0,
                  mode: "migrated",
                },
              ]
            : [];

      const translatedDupHist = dupHist.map((h) => ({
        ...h,
        chosen: translateChoice(h.chosen, dupInfo),
      }));

      canonRec.history = [...(canonRec.history || []), ...translatedDupHist];
      canonRec.inWrongBook = Boolean(canonRec.inWrongBook || dupRec.inWrongBook);
      canonRec.everWrong = Boolean(canonRec.everWrong || dupRec.everWrong);

      const canonNote = String(canonRec.note || "").trim();
      const dupNote = String(dupRec.note || "").trim();
      if (dupNote && dupNote !== canonNote) {
        canonRec.note = canonNote
          ? `${canonNote}\n[原${dupInfo.dupLabel || "第" + dupInfo.dupNum + "题"}笔记] ${dupNote}`
          : dupNote;
      }

      recomputeRecordFromHistory(canonRec);
      delete targetState.records[dupId];
      migrated += 1;
    }

    if (Array.isArray(targetState.recentLog)) {
      targetState.recentLog = targetState.recentLog.map((item) => {
        if (!item || !DUPLICATE_MAP[item.qid]) return item;
        const dupInfo = DUPLICATE_MAP[item.qid];
        return {
          ...item,
          qid: dupInfo.target,
          chosen: translateChoice(item.chosen, dupInfo),
        };
      });
    }

    if (Array.isArray(targetState.sessions)) {
      for (const sess of targetState.sessions) {
        if (!sess || !Array.isArray(sess.entries)) continue;
        sess.entries = sess.entries.map((entry) => {
          if (!entry || !DUPLICATE_MAP[entry.qid]) return entry;
          const dupInfo = DUPLICATE_MAP[entry.qid];
          return {
            ...entry,
            qid: dupInfo.target,
            chosen: translateChoice(entry.chosen, dupInfo),
          };
        });
      }
    }

    if (targetState.srs && typeof targetState.srs === "object") {
      for (const dupId of Object.keys(targetState.srs)) {
        const dupInfo = DUPLICATE_MAP[dupId];
        if (!dupInfo) continue;
        const dupCard = targetState.srs[dupId];
        const targetId = dupInfo.target;
        const canonCard = targetState.srs[targetId];
        if (!canonCard || (dupCard.totalReviews || 0) > (canonCard.totalReviews || 0)) {
          targetState.srs[targetId] = dupCard;
        }
        delete targetState.srs[dupId];
      }
    }

    return migrated;
  }

  function backfillInitialSessionIfNeeded(targetState) {
    if (!targetState || (Array.isArray(targetState.sessions) && targetState.sessions.length > 0)) {
      return false;
    }
    const events = [];
    for (const [qid, rec] of Object.entries(targetState.records || {})) {
      if (!rec || rec.attempts <= 0) continue;
      if (Array.isArray(rec.history) && rec.history.length > 0) {
        for (const h of rec.history) {
          events.push({
            qid,
            chosen: h.chosen || "",
            correct: Boolean(h.correct),
            at: h.at || 0,
          });
        }
      } else {
        events.push({
          qid,
          chosen: rec.lastChosen || "",
          correct: Boolean(rec.lastCorrect),
          at: rec.lastAnsweredAt || 0,
        });
      }
    }
    if (events.length === 0) return false;

    events.sort((a, b) => (a.at || 0) - (b.at || 0));
    const firstAt = events.find((e) => e.at > 0)?.at || Date.now();
    const lastAt = events[events.length - 1]?.at || firstAt;
    targetState.sessions = [
      {
        id: "sess-backfill-1",
        seq: 1,
        label: "首轮刷题汇总",
        mode: "unseen",
        startedAt: firstAt,
        endedAt: lastAt,
        closed: true,
        entries: events,
      },
    ];
    targetState.activeSessionId = null;
    return true;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return cloneDefaultState();
      const parsed = JSON.parse(raw);
      const base = cloneDefaultState();
      const merged = {
        ...base,
        ...parsed,
        settings: { ...base.settings, ...(parsed.settings || {}) },
        records: parsed.records && typeof parsed.records === "object" ? parsed.records : {},
        recentLog: Array.isArray(parsed.recentLog) ? parsed.recentLog : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        activeSessionId: parsed.activeSessionId || null,
        srs: parsed.srs && typeof parsed.srs === "object" ? parsed.srs : {},
        ankiStats:
          parsed.ankiStats && typeof parsed.ankiStats === "object"
            ? { ...base.ankiStats, ...parsed.ankiStats }
            : { ...base.ankiStats },
      };

      const hasDups = Object.keys(merged.records).some((k) => Boolean(DUPLICATE_MAP[k]));
      if (hasDups && !localStorage.getItem(STORAGE_KEY + "_backup_pre_merge")) {
        try {
          localStorage.setItem(STORAGE_KEY + "_backup_pre_merge", raw);
        } catch {
          // ignore quota error on backup
        }
      }

      initialMigrationCount = migrateDuplicateRecords(merged);
      const didBackfill = backfillInitialSessionIfNeeded(merged);
      if (initialMigrationCount > 0 || didBackfill) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
      }
      return merged;
    } catch (err) {
      console.error("[loadState failed]", err);
      try {
        if (localStorage.getItem(STORAGE_KEY)) {
          loadFailed = true;
        }
      } catch {
        // ignore storage read error
      }
      return cloneDefaultState();
    }
  }

  function saveState(skipCloudPush = false) {
    if (loadFailed) return;
    try {
      state.updatedAt = Date.now();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      if (!skipCloudPush) {
        scheduleCloudPush();
      }
    } catch (err) {
      showToast("本地存储写入失败：" + (err?.message || "空间不足"));
    }
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function highlightText(text, tokens) {
    const raw = String(text ?? "");
    const cleanTokens = Array.from(
      new Set(
        (tokens || [])
          .map((t) => String(t || "").trim())
          .filter(Boolean)
      )
    ).sort((a, b) => b.length - a.length);

    if (cleanTokens.length === 0) return escapeHtml(raw);
    const pattern = new RegExp(`(${cleanTokens.map(escapeRegExp).join("|")})`, "gi");
    let out = "";
    let lastIndex = 0;
    for (const match of raw.matchAll(pattern)) {
      const idx = match.index ?? 0;
      if (idx > lastIndex) {
        out += escapeHtml(raw.slice(lastIndex, idx));
      }
      out += `<mark class="hl">${escapeHtml(match[0])}</mark>`;
      lastIndex = idx + match[0].length;
    }
    if (lastIndex < raw.length) {
      out += escapeHtml(raw.slice(lastIndex));
    }
    return out;
  }

  function parseSearchQuery(rawQuery) {
    const trimmed = String(rawQuery || "").trim();
    if (!trimmed) {
      return { exactType: null, exactNum: null, sourceSet: null, sourceNum: null, tokens: [] };
    }
    let exactType = null;
    let exactNum = null;
    let sourceSet = null;
    let sourceNum = null;

    const mUnit = trimmed.match(/^(?:习题|单元)\s*([1-4])\s*#?\s*(\d+)\s*题?$/);
    const mTyped = trimmed.match(/^(单选|多选|判断|填空)\s*#?\s*(\d+)\s*题?$/);
    const mPlain = trimmed.match(/^(?:#|第)?\s*(\d+)\s*题?$/);
    if (mUnit) {
      sourceSet = Number(mUnit[1]);
      sourceNum = Number(mUnit[2]);
    } else if (mTyped) {
      const map = { 单选: "single", 多选: "multi", 判断: "judge", 填空: "blank" };
      exactType = map[mTyped[1]] || null;
      exactNum = Number(mTyped[2]);
    } else if (mPlain) {
      exactNum = Number(mPlain[1]);
    }

    const tokens = trimmed
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean);

    return { exactType, exactNum, sourceSet, sourceNum, tokens };
  }

  function searchBankQuestions(rawQuery, baseList) {
    const parsed = parseSearchQuery(rawQuery);
    if (!String(rawQuery || "").trim()) {
      return { items: baseList.slice(), tokens: [], parsed };
    }

    const { exactType, exactNum, sourceSet, sourceNum, tokens } = parsed;
    const lowerTokens = tokens.map((t) => t.toLowerCase());
    const scored = [];

    for (const q of baseList) {
      const rec = getRecord(q.id);
      const mergedList = Array.isArray(q.mergedSources) ? q.mergedSources : [];

      if (sourceSet !== null && sourceNum !== null) {
        const targetLabel = `习题${sourceSet} #${sourceNum}`;
        if (q.sourceLabel === targetLabel || mergedList.includes(targetLabel)) {
          scored.push({ q, rank: 0 });
          continue;
        }
      }

      const isExactNum =
        exactNum !== null && q.num === exactNum && (!exactType || q.type === exactType);

      if (isExactNum) {
        scored.push({ q, rank: 0 });
        continue;
      }

      const typeLabel = getTypeMeta(q.type).label;
      const mergedStr = mergedList.join(" ");
      const blankStr = q.type === "blank" ? (q.blanks || []).join(" ") : "";
      const aliasStr =
        q.type === "blank" && Array.isArray(q.blankAliases)
          ? q.blankAliases.flat().join(" ")
          : "";
      const hay = [
        String(q.num),
        `#${q.num}`,
        `第${q.num}题`,
        q.sourceLabel || "",
        q.unitName || "",
        q.unitFullName || "",
        mergedStr,
        typeLabel,
        q.stem,
        (q.options || []).map((o) => `${o.key} ${o.text}`).join(" "),
        blankStr,
        aliasStr,
        q.tip || "",
        rec?.note || "",
      ]
        .join(" ")
        .toLowerCase();

      const allMatch = lowerTokens.every((tk) => hay.includes(tk));
      if (!allMatch) continue;

      const stemLower = q.stem.toLowerCase();
      const stemHit = lowerTokens.every((tk) => stemLower.includes(tk));
      scored.push({ q, rank: stemHit ? 1 : 2 });
    }

    scored.sort((a, b) => a.rank - b.rank || a.q.index - b.q.index);
    const hlTokens =
      sourceSet !== null && sourceNum !== null
        ? [`习题${sourceSet} #${sourceNum}`]
        : exactNum !== null
          ? [String(exactNum)]
          : tokens;
    return {
      items: scored.map((s) => s.q),
      tokens: hlTokens,
      parsed,
    };
  }

  function formatPct(num, den) {
    if (!den) return "—";
    return ((num / den) * 100).toFixed(1).replace(/\.0$/, "") + "%";
  }

  function formatTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function getRecord(qid) {
    return state.records[qid] || null;
  }

  function ensureRecord(qid) {
    if (!state.records[qid]) {
      state.records[qid] = createEmptyRecord();
    }
    return state.records[qid];
  }

  function formatMergedBadgeHtml(q) {
    if (!Array.isArray(q.mergedSources) || q.mergedSources.length === 0) return "";
    const txt = q.mergedSources.join("、");
    return `<span class="merged-badge" title="与原 ${escapeHtml(txt)} 完全重复，已自动合并保留本题">已合并重复 ${escapeHtml(txt)}</span>`;
  }

  function formatChoiceWithText(q, choiceStr) {
    if (!choiceStr) return "未作答";
    if (q.type === "blank") {
      return formatBlankDisplay(q, choiceStr);
    }
    if (q.type === "judge") {
      if (choiceStr === "A") return "对";
      if (choiceStr === "B") return "错";
      return choiceStr;
    }
    if (!/^[A-Za-z]+$/.test(choiceStr)) return choiceStr;
    const optMap = new Map((q.options || []).map((o) => [o.key, o.text]));
    return choiceStr
      .split("")
      .map((k) => `${k}. ${optMap.get(k) || ""}`)
      .join("； ");
  }

  function formatShortAnswer(q, val) {
    if (!val) return "未作答";
    if (q.type === "blank") return formatBlankDisplay(q, val);
    if (q.type === "judge") return val === "A" ? "对" : val === "B" ? "错" : val;
    return val;
  }

  const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"];

  function canShuffleQuestionOptions(q) {
    return q && (q.type === "single" || q.type === "multi");
  }

  function buildDisplayOptions(q, shouldShuffle) {
    const src = Array.isArray(q?.options) ? q.options : [];
    const allowShuffle = shouldShuffle && canShuffleQuestionOptions(q);
    const ordered = allowShuffle ? shuffleArray(src) : src;
    return ordered.map((opt, idx) => ({
      displayKey: allowShuffle ? OPTION_LETTERS[idx] || opt.key : opt.key,
      origKey: opt.key,
      text: opt.text,
    }));
  }

  function resetPracticeOptionCache() {
    practiceOptionTurnSeq += 1;
    practiceDisplayOptCache = { qid: null, turnSeq: -1, shuffled: false, options: [] };
  }

  function getPracticeDisplayOptions(q, isReviewing = false) {
    if (!q || q.type === "blank") return [];
    const shouldShuffle =
      !isReviewing && canShuffleQuestionOptions(q) && Boolean(state.settings.shuffleOptions);
    if (!shouldShuffle) {
      return buildDisplayOptions(q, false);
    }
    if (
      practiceDisplayOptCache.qid === q.id &&
      practiceDisplayOptCache.turnSeq === practiceOptionTurnSeq &&
      practiceDisplayOptCache.shuffled === shouldShuffle &&
      practiceDisplayOptCache.options.length === q.options.length
    ) {
      return practiceDisplayOptCache.options;
    }
    const opts = buildDisplayOptions(q, true);
    practiceDisplayOptCache = {
      qid: q.id,
      turnSeq: practiceOptionTurnSeq,
      shuffled: true,
      options: opts,
    };
    return opts;
  }

  function resetAnkiOptionCache() {
    ankiOptionTurnSeq += 1;
    ankiDisplayOptCache = { qid: null, turnSeq: -1, shuffled: false, options: [] };
  }

  function getAnkiDisplayOptions(q) {
    if (!q || q.type === "blank") return [];
    if (
      ankiRevealed &&
      ankiDisplayOptCache.qid === q.id &&
      ankiDisplayOptCache.turnSeq === ankiOptionTurnSeq &&
      ankiDisplayOptCache.options.length === q.options.length
    ) {
      return ankiDisplayOptCache.options;
    }
    const shouldShuffle = canShuffleQuestionOptions(q) && Boolean(state.settings.shuffleOptions);
    if (
      ankiDisplayOptCache.qid === q.id &&
      ankiDisplayOptCache.turnSeq === ankiOptionTurnSeq &&
      ankiDisplayOptCache.shuffled === shouldShuffle &&
      ankiDisplayOptCache.options.length === q.options.length
    ) {
      return ankiDisplayOptCache.options;
    }
    const opts = buildDisplayOptions(q, shouldShuffle);
    ankiDisplayOptCache = {
      qid: q.id,
      turnSeq: ankiOptionTurnSeq,
      shuffled: shouldShuffle,
      options: opts,
    };
    return opts;
  }

  function mapOrigChoiceToDisplayKeys(q, displayOptions, origChoiceStr) {
    if (!origChoiceStr) return "";
    if (q.type === "blank") return formatBlankDisplay(q, origChoiceStr);
    if (q.type === "judge") return formatShortAnswer(q, origChoiceStr);
    if (!/^[A-Za-z]+$/.test(origChoiceStr)) return origChoiceStr;
    const origSet = new Set(origChoiceStr.toUpperCase().split(""));
    const mapped = displayOptions
      .filter((o) => origSet.has(o.origKey))
      .map((o) => o.displayKey);
    if (mapped.length === 0) return origChoiceStr;
    return mapped.sort().join("");
  }

  function formatDisplayChoiceWithText(q, displayOptions, origChoiceStr) {
    if (!origChoiceStr) return "未作答";
    if (q.type === "blank") return formatBlankDisplay(q, origChoiceStr);
    if (q.type === "judge") return formatShortAnswer(q, origChoiceStr);
    if (!/^[A-Za-z]+$/.test(origChoiceStr)) return origChoiceStr;
    const origSet = new Set(origChoiceStr.toUpperCase().split(""));
    const matched = displayOptions.filter((o) => origSet.has(o.origKey));
    if (matched.length === 0) return origChoiceStr;
    return matched.map((o) => `${o.displayKey}. ${o.text}`).join("； ");
  }

  function ensureAnkiRandomRankMap() {
    if (ankiRandomSeedCache.length !== BANK.length) {
      ankiRandomSeedCache = shuffleArray(BANK.map((q) => q.id));
    }
    const map = new Map();
    ankiRandomSeedCache.forEach((qid, idx) => map.set(qid, idx));
    return map;
  }

  function computeGlobalStats() {
    let seenCount = 0;
    let totalAttempts = 0;
    let totalCorrectAttempts = 0;
    let totalWrongAttempts = 0;
    let firstTryCorrect = 0;
    let currentMastered = 0;
    let activeWrongCount = 0;
    let everWrongCount = 0;

    const byType = {
      single: { total: 0, seen: 0, attempts: 0, correctAttempts: 0, activeWrong: 0 },
      multi: { total: 0, seen: 0, attempts: 0, correctAttempts: 0, activeWrong: 0 },
      judge: { total: 0, seen: 0, attempts: 0, correctAttempts: 0, activeWrong: 0 },
      blank: { total: 0, seen: 0, attempts: 0, correctAttempts: 0, activeWrong: 0 },
    };

    for (const q of BANK) {
      const t = byType[q.type];
      if (!t) continue;
      t.total += 1;
      const rec = state.records[q.id];
      if (rec && rec.attempts > 0) {
        seenCount += 1;
        t.seen += 1;
        totalAttempts += rec.attempts;
        totalCorrectAttempts += rec.correctCount;
        totalWrongAttempts += rec.wrongCount;
        t.attempts += rec.attempts;
        t.correctAttempts += rec.correctCount;

        if (rec.history && rec.history[0]?.correct) {
          firstTryCorrect += 1;
        }
        if (rec.lastCorrect) {
          currentMastered += 1;
        }
        if (rec.inWrongBook) {
          activeWrongCount += 1;
          t.activeWrong += 1;
        }
        if (rec.everWrong) {
          everWrongCount += 1;
        }
      } else if (rec && rec.inWrongBook) {
        activeWrongCount += 1;
        t.activeWrong += 1;
        if (rec.everWrong) everWrongCount += 1;
      }
    }

    return {
      totalQuestions: BANK.length,
      seenCount,
      unseenCount: BANK.length - seenCount,
      totalAttempts,
      totalCorrectAttempts,
      totalWrongAttempts,
      firstTryCorrect,
      currentMastered,
      activeWrongCount,
      everWrongCount,
      clearedWrongCount: Math.max(0, everWrongCount - activeWrongCount),
      byType,
    };
  }

  function applyTheme() {
    const theme = state.settings.theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", theme);
    const btn = $("#btn-theme-toggle");
    if (btn) btn.textContent = theme === "dark" ? "浅色" : "深色";
  }

  function updateHeaderAndBanner() {
    const stats = computeGlobalStats();
    $("#hdr-seen").textContent = String(stats.seenCount);
    $("#hdr-total").textContent = String(stats.totalQuestions);
    const pct = stats.totalQuestions ? (stats.seenCount / stats.totalQuestions) * 100 : 0;
    $("#hdr-progress-fill").style.width = `${pct.toFixed(2)}%`;

    const badge = $("#nav-wrong-badge");
    badge.textContent = String(stats.activeWrongCount);
    badge.classList.toggle("is-zero", stats.activeWrongCount === 0);

    const ankiBadge = $("#nav-anki-badge");
    if (ankiBadge) {
      const ankiInfo = getAnkiQueue(false);
      const dueTotal = ankiInfo.counts.dueTotal;
      ankiBadge.textContent = String(dueTotal);
      ankiBadge.classList.toggle("is-zero", dueTotal === 0);
    }

    const searchTitle = $("#search-modal-title");
    if (searchTitle) {
      searchTitle.textContent = `全题库快速搜题（共 ${stats.totalQuestions} 题）`;
    }
  }

  function populateDynamicBankLabels() {
    const s = computeGlobalStats();
    const bankTypeSel = $("#bank-type");
    if (bankTypeSel) {
      const opts = [
        { val: "all", text: `全部题型 (${s.totalQuestions})` },
        { val: "single", text: `单选题 (${s.byType.single.total})` },
        { val: "multi", text: `多选题 (${s.byType.multi.total})` },
        { val: "judge", text: `判断题 (${s.byType.judge.total})` },
        { val: "blank", text: `填空题 (${s.byType.blank.total})` },
      ];
      opts.forEach(({ val, text }) => {
        const optEl = bankTypeSel.querySelector(`option[value="${val}"]`);
        if (optEl) optEl.textContent = text;
      });
    }

    const dedupList = $("#modal-dedup-list");
    if (dedupList) {
      const dups = Array.isArray(BANK_META.duplicates) ? BANK_META.duplicates : [];
      if (dups.length === 0) {
        dedupList.innerHTML = `<div class="muted">未发现重复题。</div>`;
      } else {
        dedupList.innerHTML = dups
          .map(
            (d) =>
              `<div class="dedup-summary-item"><strong>${escapeHtml(
                d.duplicate
              )}</strong> → 已合并至 <strong>${escapeHtml(d.keptSource)}</strong>（${escapeHtml(
                getTypeMeta(d.type).short
              )} #${escapeHtml(d.keptAs.split("-")[1])}）：${escapeHtml(d.stem)}</div>`
          )
          .join("");
      }
    }
  }

  function buildQueue(keepCurrentIfValid = false, keepRandomOrder = keepCurrentIfValid) {
    const { mode, typeFilter, order, unitFilter } = state.settings;
    let items = BANK.filter((q) => {
      if (unitFilter && unitFilter !== "all" && String(q.unit) !== String(unitFilter)) return false;
      if (typeFilter !== "all" && q.type !== typeFilter) return false;
      const rec = getRecord(q.id);
      if (mode === "unseen") {
        return !rec || rec.attempts === 0;
      }
      if (mode === "wrong") {
        return Boolean(rec && rec.inWrongBook);
      }
      return true;
    });

    if (order === "random") {
      if (keepRandomOrder && randomSeedCache.length > 0) {
        const validSet = new Set(items.map((q) => q.id));
        const ordered = randomSeedCache.filter((id) => validSet.has(id));
        const missing = items.filter((q) => !ordered.includes(q.id)).map((q) => q.id);
        queue = [...ordered, ...shuffleArray(missing)];
      } else {
        queue = shuffleArray(items.map((q) => q.id));
      }
      randomSeedCache = queue.slice();
    } else {
      queue = items.map((q) => q.id);
      randomSeedCache = [];
    }

    if (singlePracticeMode && currentQid && QUESTION_MAP.has(currentQid)) {
      return;
    }

    if (keepCurrentIfValid && currentQid && (submittedThisTurn || queue.includes(currentQid))) {
      return;
    }

    currentQid = queue.length > 0 ? queue[0] : null;
    selectedKeys = new Set();
    blankInputValues = [];
    submittedThisTurn = false;
    lastTurnResult = null;
  }

  function renderPracticeControls() {
    $$(".seg-btn[data-mode]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.mode === state.settings.mode);
    });
    const unitSel = $("#practice-unit-filter");
    if (unitSel) unitSel.value = state.settings.unitFilter || "all";
    $("#practice-type-filter").value = state.settings.typeFilter;
    $("#practice-order").value = state.settings.order;

    const shuffleChk = $("#practice-shuffle-options");
    if (shuffleChk) {
      const checked = Boolean(state.settings.shuffleOptions);
      shuffleChk.checked = checked;
      shuffleChk.closest(".toggle-chip")?.classList.toggle("is-checked", checked);
    }

    const reshuffleBtn = $("#btn-practice-reshuffle");
    if (reshuffleBtn) {
      const anyShuffled = state.settings.order === "random" || Boolean(state.settings.shuffleOptions);
      reshuffleBtn.textContent = anyShuffled ? "重新洗牌" : "一键乱序";
      reshuffleBtn.classList.toggle("is-active", anyShuffled);
    }

    const info = $("#practice-queue-info");
    const mobilePill = $("#mobile-queue-pill");
    if (singlePracticeMode && currentQid) {
      info.textContent = "单题重练模式";
      if (mobilePill) mobilePill.textContent = "单题重练";
      return;
    }

    const modeLabel =
      state.settings.mode === "unseen"
        ? "未刷"
        : state.settings.mode === "wrong"
          ? "待消灭错题"
          : "本组共";
    let displayCount = queue.length;
    if (submittedThisTurn && currentQid && state.settings.mode === "unseen" && queue.includes(currentQid)) {
      const r = getRecord(currentQid);
      if (r && r.attempts > 0) displayCount = Math.max(0, queue.length - 1);
    } else if (
      submittedThisTurn &&
      currentQid &&
      state.settings.mode === "wrong" &&
      queue.includes(currentQid)
    ) {
      const r = getRecord(currentQid);
      if (r && !r.inWrongBook) displayCount = Math.max(0, queue.length - 1);
    }
    info.textContent = `${modeLabel} ${displayCount} 题`;
    if (mobilePill) {
      const shortLabel = state.settings.mode === "wrong" ? "错题" : state.settings.mode === "all" ? "共" : "未刷";
      mobilePill.textContent = `${shortLabel} ${displayCount} 题`;
    }
  }

  function getReviewStartCursor() {
    if (
      submittedThisTurn &&
      currentQid &&
      state.recentLog[0] &&
      state.recentLog[0].qid === currentQid
    ) {
      return 1;
    }
    return 0;
  }

  function getActivePracticeQid() {
    if (reviewCursor !== null && state.recentLog[reviewCursor]) {
      return state.recentLog[reviewCursor].qid;
    }
    return currentQid;
  }

  function resetMobileScrollTop() {
    if (window.innerWidth <= 720) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  function goToPrevQuestion() {
    if (state.recentLog.length === 0) {
      showToast("暂无可回看的上一题记录");
      return;
    }
    if (reviewCursor === null) {
      const startIdx = getReviewStartCursor();
      if (startIdx >= state.recentLog.length) {
        showToast("已经是第一道作答记录了");
        return;
      }
      reviewCursor = startIdx;
    } else {
      if (reviewCursor + 1 >= state.recentLog.length) {
        showToast("已经是最早一条作答记录了");
        return;
      }
      reviewCursor += 1;
    }
    mobileDetailOpen = false;
    resetMobileScrollTop();
    renderPractice();
  }

  function goForwardFromReview() {
    if (reviewCursor === null) return;
    const minCursor = getReviewStartCursor();
    if (reviewCursor > minCursor) {
      reviewCursor -= 1;
    } else {
      reviewCursor = null;
    }
    mobileDetailOpen = false;
    resetMobileScrollTop();
    renderPractice();
  }

  function exitReviewMode() {
    if (reviewCursor === null) return;
    reviewCursor = null;
    mobileDetailOpen = false;
    resetMobileScrollTop();
    renderPractice();
  }

  function renderPractice() {
    renderPracticeControls();

    const card = $("#question-card");
    const empty = $("#practice-empty");
    const reviewBanner = $("#review-banner");
    const preNav = $("#card-pre-nav");

    const isReviewing = reviewCursor !== null && Boolean(state.recentLog[reviewCursor]);
    if (reviewCursor !== null && !isReviewing) {
      reviewCursor = null;
    }

    if (!isReviewing && (!currentQid || !QUESTION_MAP.has(currentQid))) {
      card.hidden = true;
      empty.hidden = false;
      const mobileDock = $("#mobile-practice-dock");
      if (mobileDock) mobileDock.hidden = true;
      renderPracticeEmptyState();
      return;
    }

    card.hidden = false;
    empty.hidden = true;

    const reviewItem = isReviewing ? state.recentLog[reviewCursor] : null;
    const q = isReviewing ? QUESTION_MAP.get(reviewItem.qid) : QUESTION_MAP.get(currentQid);
    if (!q) {
      reviewCursor = null;
      renderPractice();
      return;
    }
    const rec = getRecord(q.id);

    if (isReviewing) {
      reviewBanner.hidden = false;
      const timeLabel = reviewItem.at ? formatTime(reviewItem.at) : "批阅导入";
      $("#review-banner-info").textContent = `正在回看历史作答（第 ${reviewCursor + 1} / ${
        state.recentLog.length
      } 条 · ${timeLabel} · 不影响当前进度）`;
    } else {
      reviewBanner.hidden = true;
    }

    const meta = getTypeMeta(q.type);
    const typeTag = $("#q-type-tag");
    typeTag.textContent = meta.label;
    typeTag.className = `q-type-tag ${meta.cls}`.trim();

    $("#q-num-tag").textContent = `${meta.short} 第 ${q.num} 题`;

    const unitBadge = $("#q-unit-badge");
    if (unitBadge) {
      const u = UNIT_META[q.unit];
      unitBadge.hidden = !u;
      if (u) {
        unitBadge.textContent = q.sourceLabel || u.short;
        unitBadge.title = `${u.fullName} · ${q.sourceLabel || ""}`;
      }
    }

    const mergedBadge = $("#q-merged-badge");
    if (Array.isArray(q.mergedSources) && q.mergedSources.length > 0) {
      mergedBadge.hidden = false;
      mergedBadge.textContent = `已合并重复 ${q.mergedSources.join("、")}`;
    } else {
      mergedBadge.hidden = true;
    }

    const shuffleSuffix =
      !isReviewing && canShuffleQuestionOptions(q) && state.settings.shuffleOptions
        ? " · 选项已打乱"
        : "";
    const posIdx = queue.indexOf(q.id);
    $("#q-queue-pos").textContent = isReviewing
      ? "（历史回看）"
      : singlePracticeMode
        ? `（单题直达${shuffleSuffix}）`
        : posIdx >= 0
          ? `队列 ${posIdx + 1} / ${queue.length}${shuffleSuffix}`
          : shuffleSuffix
            ? `（${shuffleSuffix.slice(3)}）`
            : "";

    const histTag = $("#q-history-tag");
    histTag.classList.remove("has-wrong", "is-mastered");
    if (!rec || rec.attempts === 0) {
      histTag.textContent = "未刷";
    } else {
      const acc = formatPct(rec.correctCount, rec.attempts);
      histTag.textContent = `已刷 ${rec.attempts} 次 · 错 ${rec.wrongCount} 次 · 准确率 ${acc}`;
      if (rec.inWrongBook) {
        histTag.classList.add("has-wrong");
      } else {
        histTag.classList.add("is-mastered");
      }
    }

    $("#q-stem").textContent = q.stem;

    const optList = $("#options-list");
    const blankWrap = $("#blank-inputs");
    const submitRow = $("#submit-row");
    const giveUpBtn = $("#btn-give-up-blank");
    const showResultNow = isReviewing || submittedThisTurn;
    let displayOptions = [];

    if (q.type === "blank") {
      optList.innerHTML = "";
      optList.hidden = true;
      blankWrap.hidden = false;
      blankWrap.innerHTML = "";

      const blanks = Array.isArray(q.blanks) ? q.blanks : [];
      if (!showResultNow && blankInputValues.length !== blanks.length) {
        blankInputValues = blanks.map(() => "");
      }

      const shownValues = isReviewing
        ? splitBlankValue(reviewItem.chosen)
        : showResultNow
          ? splitBlankValue(lastTurnResult?.chosen)
          : blankInputValues;

      const slotResults = showResultNow
        ? isReviewing
          ? gradeBlankAnswer(q, shownValues).slotResults
          : Array.isArray(lastTurnResult?.slotResults)
            ? lastTurnResult.slotResults
            : gradeBlankAnswer(q, shownValues).slotResults
        : [];

      if (q.unorderedBlanks && blanks.length > 1) {
        const hintEl = document.createElement("div");
        hintEl.className = "blank-unordered-hint";
        hintEl.textContent = `本题共 ${blanks.length} 空，顺序不限，任意排列填写均判对`;
        blankWrap.appendChild(hintEl);
      }

      blanks.forEach((ansText, idx) => {
        const field = document.createElement("div");
        field.className = "blank-field";

        const label = document.createElement("label");
        label.className = "blank-field-label";
        label.setAttribute("for", `blank-input-${idx}`);
        label.textContent = blanks.length > 1 ? `第 ${idx + 1} 空` : "请输入答案";

        const input = document.createElement("input");
        input.type = "text";
        input.id = `blank-input-${idx}`;
        input.className = "blank-input";
        input.autocomplete = "off";
        input.placeholder = blanks.length > 1 ? `填写第 ${idx + 1} 空...` : "在此输入答案...";
        const curVal = shownValues[idx] || "";
        input.value = curVal === "（未作答）" ? "" : curVal;

        if (showResultNow) {
          input.disabled = true;
          input.classList.add(slotResults[idx] ? "is-correct" : "is-wrong");
        } else {
          input.addEventListener("input", () => {
            blankInputValues[idx] = input.value;
            const hasVal = blankInputValues.some((v) => String(v || "").trim().length > 0);
            const submitBtn = $("#btn-submit-answer");
            if (submitBtn) submitBtn.disabled = !hasVal;
            const mobilePrimary = $("#btn-mobile-primary");
            if (mobilePrimary && !submittedThisTurn) mobilePrimary.disabled = !hasVal;
          });
          input.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              if (idx + 1 < blanks.length) {
                const nextEl = document.getElementById(`blank-input-${idx + 1}`);
                if (nextEl) nextEl.focus();
              } else if (blankInputValues.some((v) => String(v || "").trim().length > 0)) {
                input.blur();
                submitBlankAnswer(false);
              }
            } else if (e.key === "Escape") {
              e.preventDefault();
              input.blur();
            }
          });
        }

        field.appendChild(label);
        field.appendChild(input);

        if (showResultNow) {
          const slotAns = document.createElement("div");
          slotAns.className = "blank-slot-ans";
          const aliases =
            Array.isArray(q.blankAliases) && Array.isArray(q.blankAliases[idx])
              ? q.blankAliases[idx].filter((a) => a !== ansText)
              : [];
          const aliasText = aliases.length > 0 ? `（亦接受：${aliases.join(" / ")}）` : "";
          slotAns.innerHTML = slotResults[idx]
            ? `<span class="text-success">✓ 正确</span><span class="muted">标准答案：${escapeHtml(
                ansText
              )}${escapeHtml(aliasText)}</span>`
            : `<span class="text-danger">✕ 有误</span><span>标准答案：<strong class="text-success">${escapeHtml(
                ansText
              )}</strong>${escapeHtml(aliasText)}</span>`;
          field.appendChild(slotAns);
        }

        blankWrap.appendChild(field);
      });

      if (!showResultNow) {
        submitRow.hidden = false;
        giveUpBtn.hidden = false;
        const submitBtn = $("#btn-submit-answer");
        submitBtn.disabled = !blankInputValues.some((v) => String(v || "").trim().length > 0);
        $("#submit-shortcut-hint").textContent =
          blanks.length > 1
            ? "填空题：按 Enter 跳到下一空或提交；Esc 退出输入框"
            : "填空题：输入后按 Enter 提交；不会可点「不会 / 看答案」";
        setTimeout(() => {
          const first = document.getElementById("blank-input-0");
          if (first && activeView === "practice" && !document.querySelector(".modal-backdrop:not([hidden])")) {
            first.focus();
          }
        }, 0);
      } else {
        submitRow.hidden = true;
        giveUpBtn.hidden = true;
      }
    } else {
      blankWrap.hidden = true;
      blankWrap.innerHTML = "";
      giveUpBtn.hidden = true;
      optList.hidden = false;
      optList.innerHTML = "";

      const answerSet = new Set(q.answer.split(""));
      const displaySelectedSet = isReviewing
        ? new Set(String(reviewItem.chosen || "").split(""))
        : selectedKeys;

      displayOptions = isReviewing
        ? buildDisplayOptions(q, false)
        : submittedThisTurn && Array.isArray(lastTurnResult?.displayOptions)
          ? lastTurnResult.displayOptions
          : getPracticeDisplayOptions(q, false);

      for (const opt of displayOptions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "option-btn";
        btn.dataset.key = opt.origKey;
        btn.dataset.displayKey = opt.displayKey;

        const isSelected = displaySelectedSet.has(opt.origKey);
        if (isSelected && !showResultNow) {
          btn.classList.add("is-selected");
        }

        let flagHtml = "";
        if (showResultNow) {
          btn.disabled = true;
          const isRight = answerSet.has(opt.origKey);
          if (isRight) {
            btn.classList.add("is-correct");
            flagHtml = `<span class="option-flag text-success">${isSelected ? "选对" : "正确答案"}</span>`;
          } else if (isSelected) {
            btn.classList.add("is-wrong");
            flagHtml = `<span class="option-flag text-danger">你选了（错）</span>`;
          }
        }

        btn.innerHTML = `
          <span class="option-key">${escapeHtml(opt.displayKey)}</span>
          <span class="option-text">${escapeHtml(opt.text)}</span>
          ${flagHtml}
        `;

        if (!showResultNow) {
          btn.addEventListener("click", () => handleOptionClick(opt.origKey));
        }
        optList.appendChild(btn);
      }

      const needManualSubmit =
        !showResultNow && (q.type === "multi" || !state.settings.autoSubmitSingle);
      submitRow.hidden = !needManualSubmit;
      if (needManualSubmit) {
        const submitBtn = $("#btn-submit-answer");
        submitBtn.disabled = selectedKeys.size === 0;
        $("#submit-shortcut-hint").textContent =
          q.type === "multi"
            ? "多选题：可点选多个选项，快捷键 A-D / 1-4 选择，Enter 提交"
            : q.type === "judge"
              ? "判断题：快捷键 A/1 对，B/2 错，Enter 提交"
              : "快捷键：A-D / 1-4 选择，Enter 提交";
      }
    }

    const canGoPrev =
      state.recentLog.length > 0 &&
      (isReviewing
        ? reviewCursor + 1 < state.recentLog.length
        : getReviewStartCursor() < state.recentLog.length);

    if (!showResultNow) {
      preNav.hidden = false;
      const preBtn = $("#btn-prev-question-pre");
      preBtn.disabled = !canGoPrev;
      $("#pre-nav-hint").textContent = canGoPrev
        ? `可按 ← 回看上一题（共 ${state.recentLog.length} 条记录）`
        : "暂无历史作答可回看";
    } else {
      preNav.hidden = true;
    }

    const fbPanel = $("#feedback-panel");
    let turnRes = null;
    if (!showResultNow) {
      fbPanel.hidden = true;
      mobileDetailOpen = false;
    } else {
      fbPanel.hidden = false;
      turnRes = isReviewing
        ? { chosen: reviewItem.chosen, correct: reviewItem.correct }
        : lastTurnResult;
      renderFeedback(q, turnRes, isReviewing, canGoPrev, displayOptions);
    }
    renderMobilePracticeDock(q, showResultNow, turnRes, isReviewing, canGoPrev, displayOptions);
  }

  function renderMobilePracticeDock(q, showResultNow, turnRes, isReviewing, canGoPrev, displayOptions) {
    const dock = $("#mobile-practice-dock");
    if (!dock) return;
    const card = $("#question-card");
    const statusBar = $("#mobile-dock-status");
    const resultEl = $("#mobile-dock-result");
    const markEqBtn = $("#btn-mobile-mark-eq");
    const toggleDetailBtn = $("#btn-mobile-toggle-detail");
    const prevBtn = $("#btn-mobile-prev");
    const giveUpBtn = $("#btn-mobile-giveup");
    const wbBtn = $("#btn-mobile-wb");
    const primaryBtn = $("#btn-mobile-primary");

    dock.hidden = false;
    if (prevBtn) prevBtn.disabled = !canGoPrev;
    if (card) card.classList.toggle("is-mobile-detail-open", Boolean(showResultNow && mobileDetailOpen));

    if (!showResultNow) {
      if (statusBar) statusBar.hidden = true;
      if (wbBtn) wbBtn.hidden = true;
      if (markEqBtn) markEqBtn.hidden = true;

      if (q.type === "blank") {
        if (giveUpBtn) giveUpBtn.hidden = false;
        const hasVal = blankInputValues.some((v) => String(v || "").trim().length > 0);
        if (primaryBtn) {
          primaryBtn.textContent = "提交答案";
          primaryBtn.disabled = !hasVal;
        }
      } else {
        if (giveUpBtn) giveUpBtn.hidden = true;
        const needManual = q.type === "multi" || !state.settings.autoSubmitSingle;
        if (primaryBtn) {
          if (needManual) {
            primaryBtn.textContent = selectedKeys.size > 0 ? `提交答案 (${selectedKeys.size})` : "提交答案";
            primaryBtn.disabled = selectedKeys.size === 0;
          } else {
            primaryBtn.textContent = "轻点选项作答";
            primaryBtn.disabled = true;
          }
        }
      }
      return;
    }

    // 已判题或历史回看状态
    if (giveUpBtn) giveUpBtn.hidden = true;
    const rec = ensureRecord(q.id);
    const isShuffled =
      !isReviewing &&
      canShuffleQuestionOptions(q) &&
      Array.isArray(displayOptions) &&
      displayOptions.some((o) => o.displayKey !== o.origKey);
    const dispAns = isShuffled
      ? mapOrigChoiceToDisplayKeys(q, displayOptions, q.answer)
      : formatShortAnswer(q, q.answer);

    if (statusBar) {
      statusBar.hidden = false;
      statusBar.className = `mobile-dock-status ${turnRes?.correct ? "is-correct" : "is-wrong"}`;
    }
    if (resultEl) {
      if (turnRes?.correct) {
        resultEl.textContent = turnRes.overridden
          ? "✓ 已改判为对"
          : isReviewing
            ? "✓ 当时答对"
            : "✓ 回答正确";
      } else {
        resultEl.textContent = `✕ ${isReviewing ? "当时答错" : "答错"} · 正确：${dispAns}`;
      }
    }
    if (markEqBtn) {
      markEqBtn.hidden = !(
        !isReviewing &&
        q.type === "blank" &&
        turnRes &&
        !turnRes.correct &&
        turnRes.chosen &&
        turnRes.chosen !== "（未作答）"
      );
    }
    if (toggleDetailBtn) {
      toggleDetailBtn.textContent = mobileDetailOpen ? "收起 ▾" : "详情/笔记 ▴";
    }
    if (wbBtn) {
      wbBtn.hidden = false;
      wbBtn.textContent = rec.inWrongBook ? "已掌握" : "加错题";
    }
    if (primaryBtn) {
      primaryBtn.disabled = false;
      if (isReviewing) {
        const minCursor = getReviewStartCursor();
        primaryBtn.textContent = reviewCursor > minCursor ? "较近一题 →" : "回当前题 →";
      } else if (singlePracticeMode) {
        primaryBtn.textContent = "继续刷题 →";
      } else {
        primaryBtn.textContent = "下一题 →";
      }
    }
  }

  function renderFeedback(q, res, isReviewing = false, canGoPrev = false, displayOptions = null) {
    const rec = ensureRecord(q.id);
    const optsForDisplay =
      Array.isArray(displayOptions) && displayOptions.length > 0
        ? displayOptions
        : buildDisplayOptions(q, false);
    const isShuffledThisTurn =
      !isReviewing &&
      canShuffleQuestionOptions(q) &&
      optsForDisplay.some((o) => o.displayKey !== o.origKey);
    const dispChosen = isShuffledThisTurn
      ? mapOrigChoiceToDisplayKeys(q, optsForDisplay, res.chosen)
      : formatShortAnswer(q, res.chosen);
    const dispAns = isShuffledThisTurn
      ? mapOrigChoiceToDisplayKeys(q, optsForDisplay, q.answer)
      : formatShortAnswer(q, q.answer);

    const banner = $("#feedback-banner");
    banner.className = `feedback-banner ${res.correct ? "is-correct" : "is-wrong"}`;
    const overrideNote = res.overridden ? "（已按等价改判为对）" : "";
    banner.innerHTML = res.correct
      ? `<span>✓ ${isReviewing ? "当时回答正确" : "回答正确"}${overrideNote}</span><span>本题累计准确率 ${formatPct(
          rec.correctCount,
          rec.attempts
        )}</span>`
      : q.type === "blank"
        ? `<span>✕ ${isReviewing ? "当时回答错误" : "回答有误（已记入错题本）"}</span><span>可对照下方标准答案</span>`
        : `<span>✕ ${isReviewing ? "当时回答错误" : "回答错误（已记入错题本）"}</span><span>错选：${escapeHtml(
            dispChosen
          )} → 正确：${escapeHtml(dispAns)}${
            isShuffledThisTurn ? `（原卷正解 ${escapeHtml(q.answer)}）` : ""
          }</span>`;

    const yoursBox = $("#compare-yours-box");
    yoursBox.className = `compare-box compare-yours ${res.correct ? "is-correct" : "is-wrong"}`;
    $("#compare-yours-val").textContent = formatDisplayChoiceWithText(q, optsForDisplay, res.chosen);
    $("#compare-correct-val").textContent = formatDisplayChoiceWithText(q, optsForDisplay, q.answer);

    const overrideRow = $("#blank-override-row");
    if (overrideRow) {
      overrideRow.hidden = !(
        !isReviewing &&
        q.type === "blank" &&
        !res.correct &&
        res.chosen &&
        res.chosen !== "（未作答）"
      );
    }

    const wrongChoices = Object.entries(rec.wrongChoices || {});
    const wrongChips =
      wrongChoices.length > 0
        ? `<div class="wrong-chip-row"><span>${
            q.type === "blank"
              ? "历史曾错填："
              : isShuffledThisTurn
                ? "历史曾错选（按原卷选项记录）："
                : "历史曾错选："
          }</span>${wrongChoices
            .map(
              ([choice, count]) =>
                `<span class="wrong-chip">${escapeHtml(
                  q.type === "blank"
                    ? formatBlankDisplay(q, choice)
                    : q.type === "judge"
                      ? formatShortAnswer(q, choice)
                      : `${choice}（${formatChoiceWithText(q, choice)}）`
                )}×${count}</span>`
            )
            .join("")}</div>`
        : `<div class="muted">${q.type === "blank" ? "暂无错填记录" : "暂无错选记录"}</div>`;

    $("#q-memory-summary").innerHTML = `
      <div>本题记忆：共刷过 <strong>${rec.attempts}</strong> 次 · 答对 <strong>${rec.correctCount}</strong> 次 · 答错 <strong>${rec.wrongCount}</strong> 次 · 准确率 <strong>${formatPct(rec.correctCount, rec.attempts)}</strong></div>
      ${wrongChips}
    `;

    const tipBox = $("#q-tip-box");
    if (q.tip) {
      tipBox.hidden = false;
      tipBox.textContent = q.tip;
    } else {
      tipBox.hidden = true;
    }

    $("#q-note-input").value = rec.note || "";

    const prevBtn = $("#btn-prev-question");
    prevBtn.disabled = !canGoPrev;
    prevBtn.textContent = isReviewing ? "← 更早一题（←）" : "← 上一题（←）";

    const toggleWbBtn = $("#btn-toggle-wrongbook");
    toggleWbBtn.textContent = rec.inWrongBook ? "标为已掌握（M）" : "加入错题本（M）";

    const returnBottomBtn = $("#btn-review-return-bottom");
    returnBottomBtn.hidden = !isReviewing;

    const nextBtn = $("#btn-next-question");
    if (isReviewing) {
      const minCursor = getReviewStartCursor();
      nextBtn.textContent =
        reviewCursor > minCursor ? "较近一题（Enter / →）" : "回到当前题（Enter / →）";
    } else if (singlePracticeMode) {
      nextBtn.textContent = "返回继续刷未做题（Enter / →）";
    } else if (state.settings.mode === "unseen") {
      const remainingAfter = queue.filter((id) => {
        if (id === q.id) return false;
        const r = getRecord(id);
        return !r || r.attempts === 0;
      }).length;
      nextBtn.textContent =
        remainingAfter > 0
          ? `下一题 · 剩 ${remainingAfter} 未刷（Enter / →）`
          : "完成本轮（Enter / →）";
    } else {
      nextBtn.textContent = "下一题（Enter / →）";
    }
  }

  function renderPracticeEmptyState() {
    const stats = computeGlobalStats();
    const { mode, typeFilter, unitFilter } = state.settings;
    const typeLabel = typeFilter === "all" ? "全部题型" : getTypeMeta(typeFilter).label;
    const unitLabel =
      unitFilter && unitFilter !== "all" && UNIT_META[unitFilter]
        ? `${UNIT_META[unitFilter].short} · `
        : "";

    const titleEl = $("#empty-title");
    const descEl = $("#empty-desc");
    const statsRow = $("#empty-stats-row");
    const actionsEl = $("#empty-actions");

    statsRow.innerHTML = `
      <span class="progress-pill">已刷 ${stats.seenCount} / ${stats.totalQuestions}</span>
      <span class="progress-pill">总准确率 ${formatPct(stats.totalCorrectAttempts, stats.totalAttempts)}</span>
      <span class="progress-pill">待消灭错题 ${stats.activeWrongCount} 题</span>
    `;

    actionsEl.innerHTML = "";

    if (mode === "unseen") {
      titleEl.textContent = `${unitLabel}${typeLabel}未做新题已全部刷完！`;
      descEl.textContent = "系统已记住你刷过的每一道题，不会重复出题。接下来可以专攻错题本，或切换全题库复习。";
      if (stats.activeWrongCount > 0) {
        const b1 = document.createElement("button");
        b1.type = "button";
        b1.className = "btn btn-primary";
        b1.textContent = `去刷错题本（${stats.activeWrongCount} 题）`;
        b1.onclick = () => switchPracticeMode("wrong", "all", "all");
        actionsEl.appendChild(b1);
      }
      if ((typeFilter !== "all" || (unitFilter && unitFilter !== "all")) && stats.unseenCount > 0) {
        const bType = document.createElement("button");
        bType.type = "button";
        bType.className = "btn btn-outline";
        bType.textContent = `查看全部未刷题（${stats.unseenCount} 题）`;
        bType.onclick = () => switchPracticeMode("unseen", "all", "all");
        actionsEl.appendChild(bType);
      }
      const bAll = document.createElement("button");
      bAll.type = "button";
      bAll.className = "btn btn-outline";
      bAll.textContent = "切换到全题库重刷";
      bAll.onclick = () => switchPracticeMode("all", typeFilter, unitFilter || "all");
      actionsEl.appendChild(bAll);
    } else if (mode === "wrong") {
      titleEl.textContent = "当前错题本已清空！";
      descEl.textContent =
        stats.everWrongCount > 0
          ? `你已累计消灭 ${stats.clearedWrongCount} 道错题。历史错选/错填记录仍保留在「错题本 → 全部历史曾错题」中随时可查。`
          : "目前还没有错题记录，继续刷未做新题吧。";
      if (stats.unseenCount > 0) {
        const b1 = document.createElement("button");
        b1.type = "button";
        b1.className = "btn btn-primary";
        b1.textContent = `继续刷未做新题（${stats.unseenCount} 题）`;
        b1.onclick = () => switchPracticeMode("unseen", "all", "all");
        actionsEl.appendChild(b1);
      }
      const bWb = document.createElement("button");
      bWb.type = "button";
      bWb.className = "btn btn-outline";
      bWb.textContent = "去错题本查看历史错题";
      bWb.onclick = () => switchView("wrongbook");
      actionsEl.appendChild(bWb);
    } else {
      titleEl.textContent = "暂无符合筛选条件的题目";
      descEl.textContent = "请调整题型筛选条件。";
    }
  }

  function handleOptionClick(key) {
    if (submittedThisTurn || !currentQid) return;
    const q = QUESTION_MAP.get(currentQid);
    if (!q || q.type === "blank") return;

    if (q.type === "single" || q.type === "judge") {
      selectedKeys = new Set([key]);
      if (state.settings.autoSubmitSingle) {
        submitCurrentAnswer();
      } else {
        renderPractice();
      }
    } else {
      if (selectedKeys.has(key)) {
        selectedKeys.delete(key);
      } else {
        selectedKeys.add(key);
      }
      renderPractice();
    }
  }

  function getSessionModeLabel(modeKey) {
    if (modeKey === "unseen") return "未做新题";
    if (modeKey === "wrong") return "错题本专刷";
    if (modeKey === "all") return "全题库重刷";
    if (modeKey === "single-jump") return "单题定向重练";
    return "刷题练习";
  }

  function recordAnswerToSession(qid, chosen, correct, at, modeUsed) {
    if (!Array.isArray(state.sessions)) state.sessions = [];
    const SESSION_GAP_MS = 30 * 60 * 1000;
    const modeKey = modeUsed === "single-jump" ? state.settings.mode : modeUsed;
    let active = state.sessions.find((s) => s.id === state.activeSessionId && !s.closed);

    const shouldSplit =
      !active ||
      active.mode !== modeKey ||
      (active.endedAt && at - active.endedAt > SESSION_GAP_MS);

    if (shouldSplit) {
      if (active) active.closed = true;
      const seq = state.sessions.length + 1;
      active = {
        id: `sess-${at}-${seq}`,
        seq,
        label: getSessionModeLabel(modeKey),
        mode: modeKey,
        startedAt: at,
        endedAt: at,
        closed: false,
        entries: [],
      };
      state.sessions.push(active);
      state.activeSessionId = active.id;
    }

    active.entries.push({ qid, chosen, correct, at });
    active.endedAt = at;
  }

  function startNewSessionManually() {
    if (!Array.isArray(state.sessions)) state.sessions = [];
    const active = state.sessions.find((s) => s.id === state.activeSessionId && !s.closed);
    if (active) {
      active.closed = true;
    }
    state.activeSessionId = null;
    saveState();
    const nextSeq = state.sessions.length + 1;
    if (activeView === "stats") {
      renderStats();
    }
    showToast(`已归档本次记录，下一道作答将记为第 ${nextSeq} 次刷题`);
  }

  function commitAnswerResult(q, chosen, correct, extraTurnData = {}) {
    const now = Date.now();
    const rec = ensureRecord(q.id);
    const modeUsed = singlePracticeMode ? "single-jump" : state.settings.mode;

    rec.attempts += 1;
    rec.lastChosen = chosen;
    rec.lastCorrect = correct;
    rec.lastAnsweredAt = now;
    rec.history.push({ chosen, correct, at: now, mode: modeUsed });

    if (correct) {
      rec.correctCount += 1;
      rec.correctStreak = (rec.correctStreak || 0) + 1;
      if (rec.inWrongBook) {
        const policy = state.settings.wrongRemovePolicy;
        if (policy === "1" || (policy === "2" && rec.correctStreak >= 2)) {
          rec.inWrongBook = false;
        }
      }
    } else {
      rec.wrongCount += 1;
      rec.correctStreak = 0;
      rec.inWrongBook = true;
      rec.everWrong = true;
      rec.wrongChoices[chosen] = (rec.wrongChoices[chosen] || 0) + 1;
    }

    state.recentLog.unshift({
      qid: q.id,
      chosen,
      correct,
      at: now,
      mode: modeUsed,
    });
    if (state.recentLog.length > 300) {
      state.recentLog.length = 300;
    }

    recordAnswerToSession(q.id, chosen, correct, now, modeUsed);

    submittedThisTurn = true;
    lastTurnResult = {
      chosen,
      correct,
      at: now,
      displayOptions: q.type === "blank" ? [] : getPracticeDisplayOptions(q, false),
      ...extraTurnData,
    };
    saveState();
    updateHeaderAndBanner();
    renderPractice();
  }

  function submitCurrentAnswer() {
    if (submittedThisTurn || !currentQid) return;
    const q = QUESTION_MAP.get(currentQid);
    if (!q) return;

    if (q.type === "blank") {
      submitBlankAnswer(false);
      return;
    }

    if (selectedKeys.size === 0) return;
    const chosen = Array.from(selectedKeys).sort().join("");
    const correct = chosen === q.answer;
    commitAnswerResult(q, chosen, correct);
  }

  function submitBlankAnswer(giveUp = false) {
    if (submittedThisTurn || !currentQid) return;
    const q = QUESTION_MAP.get(currentQid);
    if (!q || q.type !== "blank") return;

    const blanks = Array.isArray(q.blanks) ? q.blanks : [];
    const values = blanks.map((_, idx) => String(blankInputValues[idx] || "").trim());
    if (!giveUp && values.every((v) => !v)) return;

    const chosen = giveUp || values.every((v) => !v) ? "（未作答）" : values.join(BLANK_SEP);
    const graded = giveUp ? { correct: false, slotResults: blanks.map(() => false) } : gradeBlankAnswer(q, values);
    commitAnswerResult(q, chosen, graded.correct, { slotResults: graded.slotResults });
  }

  function overrideBlankAsCorrect() {
    if (!submittedThisTurn || !currentQid || !lastTurnResult || lastTurnResult.correct) return;
    const q = QUESTION_MAP.get(currentQid);
    if (!q || q.type !== "blank") return;

    const rec = ensureRecord(q.id);
    const targetAt = lastTurnResult.at;
    if (rec.history.length > 0) {
      const lastH = rec.history[rec.history.length - 1];
      if (!lastH.correct && lastH.at === targetAt) {
        lastH.correct = true;
      }
    }
    const hadOtherWrong = rec.history.some((h) => !h.correct);
    recomputeRecordFromHistory(rec);
    rec.everWrong = hadOtherWrong;
    if (hadOtherWrong) {
      const policy = state.settings.wrongRemovePolicy;
      if (policy === "1" || (policy === "2" && rec.correctStreak >= 2)) {
        rec.inWrongBook = false;
      }
    } else {
      rec.inWrongBook = false;
    }

    const logItem = state.recentLog.find((it) => it && it.qid === q.id && it.at === targetAt);
    if (logItem) logItem.correct = true;

    for (const sess of state.sessions || []) {
      if (!Array.isArray(sess.entries)) continue;
      const ev = sess.entries.find((e) => e && e.qid === q.id && e.at === targetAt);
      if (ev) ev.correct = true;
    }

    lastTurnResult.correct = true;
    lastTurnResult.overridden = true;
    lastTurnResult.slotResults = (q.blanks || []).map(() => true);
    saveState();
    updateHeaderAndBanner();
    renderPractice();
    showToast("已改判为正确，并同步更新错题本与统计");
  }

  function advanceToNextQuestion() {
    if (!currentQid) return;
    const prevQid = currentQid;
    mobileDetailOpen = false;
    resetMobileScrollTop();

    resetPracticeOptionCache();

    if (singlePracticeMode) {
      singlePracticeMode = false;
      currentQid = null;
      submittedThisTurn = false;
      lastTurnResult = null;
      blankInputValues = [];
      buildQueue(false, true);
      renderPractice();
      return;
    }

    const oldIndex = queue.indexOf(prevQid);
    submittedThisTurn = false;
    lastTurnResult = null;
    selectedKeys = new Set();
    blankInputValues = [];

    // 每次翻题重新按记忆状态构建队列，严格确保已刷过的题绝不再出现在 unseen 模式中
    const prevQueue = queue.slice();
    buildQueue(false, true);

    if (state.settings.mode === "all" && queue.length > 0) {
      const idxInNew = queue.indexOf(prevQid);
      if (idxInNew >= 0) {
        currentQid = queue[(idxInNew + 1) % queue.length];
      }
    } else if (queue.length > 0 && oldIndex >= 0 && state.settings.mode === "wrong") {
      // 如果在错题本专刷中选择了“连续2次移出”或“仅手动移出”，当前题仍在队列时跳到下一题
      const nextCandidate = prevQueue
        .slice(oldIndex + 1)
        .find((id) => queue.includes(id));
      currentQid = nextCandidate || queue[0];
    }

    renderPractice();
  }

  function switchPracticeMode(
    mode,
    typeFilter = state.settings.typeFilter,
    unitFilter = state.settings.unitFilter || "all"
  ) {
    reviewCursor = null;
    singlePracticeMode = false;
    state.settings.mode = mode;
    state.settings.typeFilter = typeFilter;
    state.settings.unitFilter = unitFilter;
    submittedThisTurn = false;
    lastTurnResult = null;
    selectedKeys = new Set();
    blankInputValues = [];
    currentQid = null;
    resetPracticeOptionCache();
    saveState();
    buildQueue(false);
    switchView("practice");
  }

  function jumpToQuestion(qid) {
    if (!QUESTION_MAP.has(qid)) return;
    reviewCursor = null;
    singlePracticeMode = true;
    currentQid = qid;
    selectedKeys = new Set();
    blankInputValues = [];
    submittedThisTurn = false;
    lastTurnResult = null;
    resetPracticeOptionCache();
    switchView("practice");
  }

  function getSessionWrongQids(sess) {
    const set = new Set();
    if (!sess || !Array.isArray(sess.entries)) return set;
    for (const e of sess.entries) {
      if (e && !e.correct && QUESTION_MAP.has(e.qid)) {
        set.add(e.qid);
      }
    }
    return set;
  }

  function renderWbSessionFilterOptions() {
    const sel = $("#wb-session-filter");
    if (!sel) return;
    const prevVal = sel.value || "all";
    const sessions = (state.sessions || []).filter((s) => s.entries && s.entries.length > 0);
    const opts = [`<option value="all">全部刷题轮次</option>`];
    for (const sess of sessions.slice().reverse()) {
      const wrongSet = getSessionWrongQids(sess);
      if (wrongSet.size === 0) continue;
      opts.push(
        `<option value="${escapeHtml(sess.id)}">第${sess.seq}次 · ${escapeHtml(
          sess.label || getSessionModeLabel(sess.mode)
        )} (错${wrongSet.size}题)</option>`
      );
    }
    sel.innerHTML = opts.join("");
    if (Array.from(sel.options).some((o) => o.value === prevVal)) {
      sel.value = prevVal;
    } else {
      sel.value = "all";
    }
  }

  function importWrongFromSessions(sessionIds, replaceActive = false) {
    const idSet = new Set(sessionIds || []);
    const targetQids = new Set();
    for (const sess of state.sessions || []) {
      if (!idSet.has(sess.id)) continue;
      for (const qid of getSessionWrongQids(sess)) {
        targetQids.add(qid);
      }
    }
    if (targetQids.size === 0) {
      showToast("所选刷题记录中没有可导入的错题");
      return;
    }

    if (replaceActive) {
      for (const rec of Object.values(state.records)) {
        if (rec) rec.inWrongBook = false;
      }
    }

    let addedToActive = 0;
    for (const qid of targetQids) {
      const rec = ensureRecord(qid);
      if (!rec.inWrongBook) addedToActive += 1;
      rec.inWrongBook = true;
      rec.everWrong = true;
      rec.correctStreak = 0;
    }

    saveState();
    updateHeaderAndBanner();
    if (activeView === "wrongbook") {
      renderWrongBook();
    } else if (activeView === "anki") {
      renderAnki();
    }
    showToast(
      replaceActive
        ? `已将当前错题本切换为所选场次的 ${targetQids.size} 道错题`
        : `已追加导入 ${targetQids.size} 道错题（新增 ${addedToActive} 道待消灭错题）`
    );
  }

  function mergeWrongFromParsedBackup(parsed) {
    if (!parsed || typeof parsed !== "object") return { imported: 0, added: 0 };
    const base = cloneDefaultState();
    const tempState = {
      ...base,
      records: parsed.records && typeof parsed.records === "object" ? JSON.parse(JSON.stringify(parsed.records)) : {},
      recentLog: Array.isArray(parsed.recentLog) ? JSON.parse(JSON.stringify(parsed.recentLog)) : [],
      sessions: Array.isArray(parsed.sessions) ? JSON.parse(JSON.stringify(parsed.sessions)) : [],
    };
    migrateDuplicateRecords(tempState);

    const wrongCandidates = new Map();
    for (const [qid, srcRec] of Object.entries(tempState.records)) {
      if (!QUESTION_MAP.has(qid) || !srcRec) continue;
      if (srcRec.inWrongBook || srcRec.everWrong || (srcRec.wrongCount || 0) > 0) {
        wrongCandidates.set(qid, srcRec);
      }
    }
    for (const sess of tempState.sessions) {
      for (const qid of getSessionWrongQids(sess)) {
        if (!wrongCandidates.has(qid)) {
          wrongCandidates.set(qid, tempState.records[qid] || null);
        }
      }
    }

    let imported = 0;
    let added = 0;
    for (const [qid, srcRec] of wrongCandidates.entries()) {
      const dest = ensureRecord(qid);
      const wasActive = dest.inWrongBook;
      dest.inWrongBook = true;
      dest.everWrong = true;
      dest.correctStreak = 0;

      if (srcRec) {
        // 仅当本地完全没刷过这题时补齐来源错题统计，避免重复叠加已有记录
        if (dest.attempts === 0) {
          const srcHist = Array.isArray(srcRec.history) ? srcRec.history.filter((h) => !h.correct) : [];
          if (srcHist.length > 0) {
            dest.history = srcHist.map((h) => ({ ...h }));
          } else if (srcRec.lastChosen) {
            dest.history = [
              {
                chosen: srcRec.lastChosen,
                correct: false,
                at: srcRec.lastAnsweredAt || Date.now(),
                mode: "imported-wrong",
              },
            ];
          }
          recomputeRecordFromHistory(dest);
        } else if (srcRec.wrongChoices && typeof srcRec.wrongChoices === "object") {
          for (const [ch, cnt] of Object.entries(srcRec.wrongChoices)) {
            if (!dest.wrongChoices[ch]) {
              dest.wrongChoices[ch] = cnt;
            }
          }
        }
        const srcNote = String(srcRec.note || "").trim();
        const destNote = String(dest.note || "").trim();
        if (srcNote && srcNote !== destNote) {
          dest.note = destNote ? `${destNote}\n${srcNote}` : srcNote;
        }
      }

      imported += 1;
      if (!wasActive) added += 1;
    }

    return { imported, added };
  }

  function importWrongFromJsonFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    Promise.all(
      files.map(
        (file) =>
          new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => {
              try {
                const parsed = JSON.parse(String(reader.result || ""));
                resolve({ ok: true, name: file.name, parsed });
              } catch {
                resolve({ ok: false, name: file.name });
              }
            };
            reader.onerror = () => resolve({ ok: false, name: file.name });
            reader.readAsText(file, "utf-8");
          })
      )
    ).then((results) => {
      let totalImported = 0;
      let totalAdded = 0;
      let badFiles = 0;
      for (const res of results) {
        if (!res.ok) {
          badFiles += 1;
          continue;
        }
        const { imported, added } = mergeWrongFromParsedBackup(res.parsed);
        totalImported += imported;
        totalAdded += added;
      }

      saveState();
      updateHeaderAndBanner();
      renderWbImportModal();
      if (activeView === "wrongbook") renderWrongBook();
      if (badFiles > 0 && totalImported === 0) {
        showToast("备份文件解析失败，请确认选择的是导出的 .json 进度文件");
      } else {
        showToast(
          `已从 ${files.length - badFiles} 个备份合并 ${totalImported} 道错题（新增 ${totalAdded} 道待消灭）`
        );
      }
    });
  }

  function updateWbImportSummary() {
    const checks = Array.from(document.querySelectorAll("[data-wb-imp-sess]:checked"));
    const selectedIds = checks.map((c) => c.dataset.wbImpSess);
    const uniqueWrong = new Set();
    let newAdd = 0;
    for (const sess of state.sessions || []) {
      if (!selectedIds.includes(sess.id)) continue;
      for (const qid of getSessionWrongQids(sess)) {
        uniqueWrong.add(qid);
      }
    }
    for (const qid of uniqueWrong) {
      const r = getRecord(qid);
      if (!r || !r.inWrongBook) newAdd += 1;
    }

    const sumEl = $("#wb-imp-summary");
    const appendBtn = $("#btn-wb-imp-append");
    const replaceBtn = $("#btn-wb-imp-replace");
    if (selectedIds.length === 0) {
      sumEl.textContent = "请勾选上方要导入的刷题场次";
      appendBtn.disabled = true;
      replaceBtn.disabled = true;
    } else {
      sumEl.innerHTML = `已勾选 <strong>${selectedIds.length}</strong> 次记录 · 去重后共 <strong>${uniqueWrong.size}</strong> 道错题（其中 <strong>${newAdd}</strong> 道将新加入当前错题本）`;
      appendBtn.disabled = uniqueWrong.size === 0;
      replaceBtn.disabled = uniqueWrong.size === 0;
    }
  }

  function renderWbImportModal() {
    const listEl = $("#wb-imp-sessions-list");
    if (!listEl) return;
    const sessions = (state.sessions || []).filter((s) => s.entries && s.entries.length > 0);
    if (sessions.length === 0) {
      listEl.innerHTML = `<div class="muted">暂无历史刷题场次记录，你也可以直接从下方导入之前导出的 .json 备份文件中的错题。</div>`;
      updateWbImportSummary();
      return;
    }

    listEl.innerHTML = "";
    const ordered = sessions.slice().reverse();
    let preCheckedFirst = false;

    for (const sess of ordered) {
      const total = sess.entries.length;
      const wrongSet = getSessionWrongQids(sess);
      const errEntries = sess.entries.filter((e) => !e.correct).length;
      const okEntries = total - errEntries;
      const hasWrong = wrongSet.size > 0;
      const notInActiveCount = Array.from(wrongSet).filter((qid) => {
        const r = getRecord(qid);
        return !r || !r.inWrongBook;
      }).length;

      const label = document.createElement("label");
      label.className = `wb-imp-item ${hasWrong ? "" : "is-disabled"}`;
      const shouldCheck = hasWrong && !preCheckedFirst;
      if (shouldCheck) preCheckedFirst = true;

      const timeText = sess.startedAt ? formatTime(sess.startedAt) : "历史记录";
      label.innerHTML = `
        <div class="wb-imp-item-left">
          <input type="checkbox" data-wb-imp-sess="${escapeHtml(sess.id)}" ${
        shouldCheck ? "checked" : ""
      } ${hasWrong ? "" : "disabled"} />
          <div>
            <div><strong>第 ${sess.seq} 次</strong> · ${escapeHtml(
        sess.label || getSessionModeLabel(sess.mode)
      )} <span class="muted">${escapeHtml(timeText)}</span></div>
            <div class="muted">共 ${total} 题 · 对 ${okEntries} / 错 ${errEntries}（去重错 ${
        wrongSet.size
      } 题${notInActiveCount > 0 ? ` · ${notInActiveCount} 题待拉回` : ""}）</div>
          </div>
        </div>
        <span class="status-pill ${hasWrong ? "status-wrong" : "status-mastered"}">${
        hasWrong ? `错 ${wrongSet.size} 题` : "全对"
      }</span>
      `;
      label.querySelector("input").addEventListener("change", updateWbImportSummary);
      listEl.appendChild(label);
    }

    updateWbImportSummary();
  }

  // 错题本视图渲染
  function renderWrongBook() {
    renderWbSessionFilterOptions();
    const stats = computeGlobalStats();
    $("#wb-kpi-active").textContent = String(stats.activeWrongCount);
    $("#wb-kpi-ever").textContent = String(stats.everWrongCount);
    $("#wb-kpi-wrong-attempts").textContent = String(stats.totalWrongAttempts);

    const practiceBtn = $("#btn-wb-practice-all");
    practiceBtn.textContent = `立即重刷当前错题（${stats.activeWrongCount} 题）`;
    practiceBtn.disabled = stats.activeWrongCount === 0;

    $("#wb-remove-policy").value = state.settings.wrongRemovePolicy || "1";

    const scope = $("#wb-scope").value;
    const sessId = $("#wb-session-filter")?.value || "all";
    const unitFilter = $("#wb-unit")?.value || "all";
    const typeFilter = $("#wb-type").value;
    const sortBy = $("#wb-sort").value;
    const keyword = $("#wb-search").value.trim().toLowerCase();

    let sessWrongSet = null;
    if (sessId !== "all") {
      const targetSess = (state.sessions || []).find((s) => s.id === sessId);
      if (targetSess) {
        sessWrongSet = getSessionWrongQids(targetSess);
      }
    }

    let list = BANK.filter((q) => {
      const rec = getRecord(q.id);
      if (!rec) return false;
      if (sessWrongSet && !sessWrongSet.has(q.id)) return false;
      if (scope === "active" && !rec.inWrongBook) return false;
      if (scope === "ever" && !rec.everWrong && !rec.inWrongBook) return false;
      if (unitFilter !== "all" && String(q.unit) !== String(unitFilter)) return false;
      if (typeFilter !== "all" && q.type !== typeFilter) return false;
      if (keyword) {
        const hay = [
          String(q.num),
          q.sourceLabel || "",
          q.unitName || "",
          q.stem,
          (q.options || []).map((o) => `${o.key} ${o.text}`).join(" "),
          q.type === "blank" ? (q.blanks || []).join(" ") : "",
          rec.note || "",
          rec.lastChosen || "",
          Object.keys(rec.wrongChoices || {}).join(" "),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      const ra = getRecord(a.id);
      const rb = getRecord(b.id);
      if (sortBy === "wrongDesc") {
        return rb.wrongCount - ra.wrongCount || a.index - b.index;
      }
      if (sortBy === "recent") {
        return (rb.lastAnsweredAt || 0) - (ra.lastAnsweredAt || 0) || a.index - b.index;
      }
      return a.index - b.index;
    });

    const container = $("#wb-list");
    container.innerHTML = "";

    if (list.length === 0) {
      container.innerHTML = `
        <div class="empty-card">
          <h3>没有匹配的错题记录</h3>
          <p class="muted">${
            sessWrongSet && sessWrongSet.size > 0 && scope === "active"
              ? "该轮次的错题目前都已消灭！可切换「全部历史曾错题」查看，或点击右上「从之前几次导入错题」重新拉回待消灭错题本。"
              : stats.activeWrongCount === 0 && scope === "active"
                ? "当前待消灭错题为 0！你可以切换上方「全部历史曾错题」回看，或点右上「从之前几次导入错题」。"
                : "尝试清空搜索词或调整筛选条件。"
          }</p>
        </div>
      `;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const q of list) {
      const rec = getRecord(q.id);
      const wrongChoiceMap = rec.wrongChoices || {};
      const wrongKeysSet =
        q.type === "blank"
          ? new Set()
          : new Set(Object.keys(wrongChoiceMap).flatMap((s) => (/^[A-Za-z]+$/.test(s) ? s.split("") : [])));
      const ansSet = q.type === "blank" ? new Set() : new Set(q.answer.split(""));

      // 最近一次错选/错填记录
      const wrongHistoryEntries = (rec.history || []).filter((h) => !h.correct);
      const latestWrongChoice =
        wrongHistoryEntries.length > 0
          ? wrongHistoryEntries[wrongHistoryEntries.length - 1].chosen
          : Object.keys(wrongChoiceMap)[0] || "";

      const card = document.createElement("article");
      card.className = "wb-card";

      const optsHtml =
        q.type === "blank"
          ? `<div class="wb-blank-box">
              <div class="wb-blank-box-label">标准答案${q.unorderedBlanks ? "（多空顺序不限）" : ""}</div>
              <div class="wb-blank-box-val">${escapeHtml(formatBlankDisplay(q, q.answer))}</div>
            </div>`
          : `<div class="wb-options-grid">${(q.options || [])
              .map((opt) => {
                const isAns = ansSet.has(opt.key);
                const wasWrongChosen = wrongKeysSet.has(opt.key) && !isAns;
                const cls = isAns
                  ? "wb-opt is-correct"
                  : wasWrongChosen
                    ? "wb-opt is-wrong-chosen"
                    : "wb-opt";
                const tag = isAns
                  ? `<span class="wb-opt-tag text-success">正确答案</span>`
                  : wasWrongChosen
                    ? `<span class="wb-opt-tag text-danger">曾错选</span>`
                    : "";
                return `
                  <div class="${cls}">
                    <span><strong>${escapeHtml(opt.key)}.</strong> ${escapeHtml(opt.text)}</span>
                    ${tag}
                  </div>
                `;
              })
              .join("")}</div>`;

      const wrongSummaryChips = Object.entries(wrongChoiceMap)
        .map(
          ([ch, cnt]) =>
            `<span class="wrong-chip">${escapeHtml(
              q.type === "blank"
                ? formatBlankDisplay(q, ch)
                : q.type === "judge"
                  ? formatShortAnswer(q, ch)
                  : `${ch}（${formatChoiceWithText(q, ch)}）`
            )}×${cnt}</span>`
        )
        .join("");

      const historyPills = (rec.history || [])
        .map(
          (h, idx) =>
            `<span class="hist-pill ${h.correct ? "is-ok" : "is-err"}">#${idx + 1} ${
              q.type === "blank" ? "填" : "选"
            }${escapeHtml(formatShortAnswer(q, h.chosen))}${h.correct ? "✓" : "✕"}</span>`
        )
        .join("");

      const latestWrongText =
        q.type === "blank"
          ? `最近错填：${formatBlankDisplay(q, latestWrongChoice)}`
          : q.type === "judge"
            ? `最近错选：${formatShortAnswer(q, latestWrongChoice)}`
            : `最近错选 ${latestWrongChoice || "—"}（${formatChoiceWithText(q, latestWrongChoice)}）`;

      const ansText =
        q.type === "blank"
          ? `标准答案：${formatBlankDisplay(q, q.answer)}`
          : q.type === "judge"
            ? `正确答案：${formatShortAnswer(q, q.answer)}`
            : `正确答案 ${q.answer}（${formatChoiceWithText(q, q.answer)}）`;

      card.innerHTML = `
        <div class="wb-card-head">
          <div class="wb-card-title">
            ${renderTypeTagHtml(q.type, false)}
            <strong>第 ${q.num} 题</strong>
            ${renderUnitBadgeHtml(q)}
            ${formatMergedBadgeHtml(q)}
            <span class="status-pill ${rec.inWrongBook ? "status-wrong" : "status-mastered"}">
              ${rec.inWrongBook ? "待消灭" : "已消灭"}
            </span>
            <span class="muted">刷过 ${rec.attempts} 次 · 错 ${rec.wrongCount} 次 · 准确率 ${formatPct(
        rec.correctCount,
        rec.attempts
      )}</span>
          </div>
          <div class="wb-card-actions">
            <button type="button" class="btn btn-outline btn-sm" data-wb-practice="${q.id}">单独再刷</button>
            <button type="button" class="btn ${
              rec.inWrongBook ? "btn-primary" : "btn-outline"
            } btn-sm" data-wb-toggle="${q.id}">
              ${rec.inWrongBook ? "标为已掌握" : "重新加入错题本"}
            </button>
          </div>
        </div>

        <p class="wb-stem">${escapeHtml(q.stem)}</p>

        ${optsHtml}

        <div class="wb-diff-bar">
          <div>
            <strong>我错什么了：</strong>
            <span class="text-danger">${escapeHtml(latestWrongText)}</span>
            →
            <span class="text-success">${escapeHtml(ansText)}</span>
          </div>
          ${
            wrongSummaryChips
              ? `<div class="wrong-chip-row"><span>${
                  q.type === "blank" ? "历次错填统计：" : "历次错选统计："
                }</span>${wrongSummaryChips}</div>`
              : ""
          }
          ${historyPills ? `<div class="wb-history-line"><span>作答轨迹：</span>${historyPills}</div>` : ""}
        </div>

        ${q.tip ? `<div class="q-tip-box">${escapeHtml(q.tip)}</div>` : ""}

        <div>
          <textarea class="wb-note-input" rows="2" data-wb-note="${q.id}" placeholder="添加个人错因笔记...">${escapeHtml(
        rec.note || ""
      )}</textarea>
        </div>
      `;

      frag.appendChild(card);
    }

    container.appendChild(frag);

    container.querySelectorAll("[data-wb-practice]").forEach((btn) => {
      btn.addEventListener("click", () => jumpToQuestion(btn.dataset.wbPractice));
    });

    container.querySelectorAll("[data-wb-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const qid = btn.dataset.wbToggle;
        const r = ensureRecord(qid);
        r.inWrongBook = !r.inWrongBook;
        if (r.inWrongBook) r.correctStreak = 0;
        saveState();
        updateHeaderAndBanner();
        renderWrongBook();
        showToast(r.inWrongBook ? "已重新加入错题本" : "已标为掌握并移出待消灭错题本");
      });
    });

    container.querySelectorAll("[data-wb-note]").forEach((ta) => {
      ta.addEventListener("input", () => {
        const r = ensureRecord(ta.dataset.wbNote);
        r.note = ta.value;
        saveState();
      });
    });
  }

  function renderDonutChart(s) {
    const el = $("#chart-donut");
    if (!el) return;
    const total = s.totalQuestions || 1;
    let mastered = 0;
    let wrong = 0;
    for (const q of BANK) {
      const r = getRecord(q.id);
      if (!r || r.attempts === 0) continue;
      if (r.inWrongBook) wrong += 1;
      else mastered += 1;
    }
    const unseen = Math.max(0, total - mastered - wrong);
    $("#chart-donut-sub").textContent = `共 ${total} 题`;

    const r = 46;
    const c = 2 * Math.PI * r;
    const lenM = (mastered / total) * c;
    const lenW = (wrong / total) * c;
    const lenU = Math.max(0, c - lenM - lenW);
    const pctMastered = formatPct(mastered, total);

    el.innerHTML = `
      <svg class="donut-svg" viewBox="0 0 120 120" aria-label="总体掌握分布环形图">
        <circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--surface-muted)" stroke-width="14" />
        ${
          lenU > 0
            ? `<circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--border)" stroke-width="14"
                stroke-dasharray="${lenU.toFixed(2)} ${c.toFixed(2)}"
                stroke-dashoffset="${(-(lenM + lenW)).toFixed(2)}"
                transform="rotate(-90 60 60)" />`
            : ""
        }
        ${
          lenW > 0
            ? `<circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--danger)" stroke-width="14"
                stroke-dasharray="${lenW.toFixed(2)} ${c.toFixed(2)}"
                stroke-dashoffset="${(-lenM).toFixed(2)}"
                transform="rotate(-90 60 60)" />`
            : ""
        }
        ${
          lenM > 0
            ? `<circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--success)" stroke-width="14"
                stroke-dasharray="${lenM.toFixed(2)} ${c.toFixed(2)}"
                stroke-dashoffset="0"
                transform="rotate(-90 60 60)" />`
            : ""
        }
        <text x="60" y="57" text-anchor="middle" font-size="18" font-weight="700" fill="var(--text)">${escapeHtml(
          pctMastered
        )}</text>
        <text x="60" y="73" text-anchor="middle" font-size="10" fill="var(--text-muted)">已掌握</text>
      </svg>
      <div class="donut-legend">
        <div class="legend-item">
          <span class="legend-label"><span class="legend-dot" style="background:var(--success)"></span>已掌握</span>
          <strong>${mastered} 题 (${formatPct(mastered, total)})</strong>
        </div>
        <div class="legend-item">
          <span class="legend-label"><span class="legend-dot" style="background:var(--danger)"></span>待消灭错题</span>
          <strong>${wrong} 题 (${formatPct(wrong, total)})</strong>
        </div>
        <div class="legend-item">
          <span class="legend-label"><span class="legend-dot" style="background:var(--border)"></span>未刷</span>
          <strong>${unseen} 题 (${formatPct(unseen, total)})</strong>
        </div>
      </div>
    `;
  }

  function renderTrendChart() {
    const el = $("#chart-trend");
    if (!el) return;
    const sessions = (state.sessions || []).filter((s) => s.entries && s.entries.length > 0);
    if (sessions.length === 0) {
      el.innerHTML = `<div class="muted">暂无刷题场次，开始作答后自动绘制趋势</div>`;
      return;
    }

    const recent = sessions.slice(-12);
    const W = 360;
    const H = 186;
    const padL = 32;
    const padR = 14;
    const padT = 18;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxCount = Math.max(1, ...recent.map((s) => s.entries.length));
    const step = plotW / recent.length;

    const points = recent.map((s, idx) => {
      const n = s.entries.length;
      const ok = s.entries.filter((e) => e.correct).length;
      const acc = (ok / n) * 100;
      const cx = padL + step * idx + step / 2;
      const cy = padT + plotH * (1 - acc / 100);
      const barH = Math.max(4, (n / maxCount) * plotH * 0.65);
      const barW = Math.min(26, Math.max(10, step * 0.44));
      return {
        seq: s.seq || idx + 1,
        n,
        acc,
        cx,
        cy,
        barH,
        barW,
      };
    });

    const gridLines = [0, 50, 100]
      .map((val) => {
        const y = padT + plotH * (1 - val / 100);
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" />
          <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="var(--text-muted)">${val}%</text>
        `;
      })
      .join("");

    const barsSvg = points
      .map(
        (p) =>
          `<rect x="${(p.cx - p.barW / 2).toFixed(1)}" y="${(padT + plotH - p.barH).toFixed(
            1
          )}" width="${p.barW.toFixed(1)}" height="${p.barH.toFixed(
            1
          )}" rx="3" fill="var(--primary-soft)" />`
      )
      .join("");

    const polySvg =
      points.length > 1
        ? `<polyline fill="none" stroke="var(--primary)" stroke-width="2.2" points="${points
            .map((p) => `${p.cx.toFixed(1)},${p.cy.toFixed(1)}`)
            .join(" ")}" />`
        : "";

    const dotsSvg = points
      .map(
        (p) => `
          <circle cx="${p.cx.toFixed(1)}" cy="${p.cy.toFixed(1)}" r="4" fill="var(--primary)" stroke="var(--surface)" stroke-width="1.5" />
          <text x="${p.cx.toFixed(1)}" y="${Math.max(11, p.cy - 7).toFixed(
            1
          )}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--text)">${p.acc.toFixed(
            0
          )}%</text>
          <text x="${p.cx.toFixed(1)}" y="${H - 16}" text-anchor="middle" font-size="9" fill="var(--text-muted)">第${
            p.seq
          }次</text>
          <text x="${p.cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="8.5" fill="var(--text-muted)">${
            p.n
          }题</text>
        `
      )
      .join("");

    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-label="历次刷题准确率趋势图">${gridLines}${barsSvg}${polySvg}${dotsSvg}</svg>`;
  }

  function renderSectionsChart() {
    const el = $("#chart-sections");
    if (!el) return;
    const buckets = [1, 2, 3, 4].map((uid) => ({
      label: UNIT_META[uid].short,
      unit: uid,
    }));

    const stats = buckets.map((b) => {
      const qs = BANK.filter((q) => q.unit === b.unit);
      let attempts = 0;
      let correct = 0;
      let seen = 0;
      let wrongQs = 0;
      for (const q of qs) {
        const r = getRecord(q.id);
        if (r && r.attempts > 0) {
          seen += 1;
          attempts += r.attempts;
          correct += r.correctCount;
          if (r.inWrongBook) wrongQs += 1;
        }
      }
      const acc = attempts > 0 ? (correct / attempts) * 100 : null;
      return { ...b, total: qs.length, seen, attempts, acc, wrongQs };
    });

    const W = 360;
    const H = 186;
    const padL = 28;
    const padR = 10;
    const padT = 18;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const step = plotW / stats.length;
    const barW = 34;

    const gridLines = [0, 50, 100]
      .map((val) => {
        const y = padT + plotH * (1 - val / 100);
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" />
          <text x="${padL - 4}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="var(--text-muted)">${val}%</text>
        `;
      })
      .join("");

    const bars = stats
      .map((b, idx) => {
        const cx = padL + step * idx + step / 2;
        const val = b.acc === null ? 0 : b.acc;
        const bh = b.acc === null ? 4 : Math.max(4, (val / 100) * plotH);
        const y = padT + plotH - bh;
        const fill =
          b.acc === null
            ? "var(--border)"
            : b.acc >= 80
              ? "var(--success)"
              : b.acc >= 60
                ? "var(--primary)"
                : "var(--danger)";
        const topLabel = b.acc === null ? "未刷" : `${b.acc.toFixed(0)}%`;
        return `
          <rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW}" height="${bh.toFixed(
            1
          )}" rx="4" fill="${fill}" />
          <text x="${cx.toFixed(1)}" y="${Math.max(11, y - 5).toFixed(
            1
          )}" text-anchor="middle" font-size="9.5" font-weight="700" fill="var(--text)">${topLabel}</text>
          <text x="${cx.toFixed(1)}" y="${H - 16}" text-anchor="middle" font-size="9.5" fill="var(--text-muted)">${
            b.label
          }</text>
          <text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="8.4" fill="var(--text-muted)">错${
            b.wrongQs
          }/${b.seen}（共${b.total}）</text>
        `;
      })
      .join("");

    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-label="分单元准确率柱状图">${gridLines}${bars}</svg>`;
  }

  function renderSessionsList() {
    const listEl = $("#st-sessions-list");
    const metaEl = $("#st-sessions-meta");
    if (!listEl) return;

    const sessions = (state.sessions || []).filter((s) => s.entries && s.entries.length > 0);
    if (sessions.length === 0) {
      metaEl.textContent = "暂无刷题记录，刷完一题后会自动归档为第 1 次记录";
      listEl.innerHTML = `<div class="muted">还没有可展开的刷题场次。</div>`;
      return;
    }

    metaEl.textContent = `共 ${sessions.length} 次刷题记录 · 默认收起，点击任意一行展开查看每题明细`;
    listEl.innerHTML = "";
    const ordered = sessions.slice().reverse();

    for (const sess of ordered) {
      const total = sess.entries.length;
      const okCount = sess.entries.filter((e) => e.correct).length;
      const errCount = total - okCount;
      const accStr = formatPct(okCount, total);
      const timeRange =
        sess.startedAt && sess.endedAt
          ? `${formatTime(sess.startedAt)} ~ ${formatTime(sess.endedAt)}`
          : formatTime(sess.endedAt || sess.startedAt) || "历史汇总";

      const typeCnt = {
        single: { ok: 0, tot: 0 },
        multi: { ok: 0, tot: 0 },
        judge: { ok: 0, tot: 0 },
        blank: { ok: 0, tot: 0 },
      };
      for (const e of sess.entries) {
        const q = QUESTION_MAP.get(e.qid);
        if (!q || !typeCnt[q.type]) continue;
        typeCnt[q.type].tot += 1;
        if (e.correct) typeCnt[q.type].ok += 1;
      }
      const typeSummaryStr = TYPE_ORDER.filter((t) => typeCnt[t].tot > 0)
        .map(
          (t) =>
            `${getTypeMeta(t).short} ${typeCnt[t].ok}/${typeCnt[t].tot}（${formatPct(
              typeCnt[t].ok,
              typeCnt[t].tot
            )}）`
        )
        .join(" · ");

      const details = document.createElement("details");
      details.className = "session-card";
      const showWrongDefault = errCount > 0;
      let filterWrongOnly = showWrongDefault;

      const badgeClass =
        total > 0 && okCount / total >= 0.8
          ? "status-mastered"
          : total > 0 && okCount / total < 0.6
            ? "status-wrong"
            : "status-unseen";

      details.innerHTML = `
        <summary class="session-summary">
          <div class="session-sum-left">
            <span class="session-chevron">▶</span>
            <span class="session-seq">第 ${sess.seq} 次</span>
            <strong>${escapeHtml(sess.label || getSessionModeLabel(sess.mode))}</strong>
            <span class="status-pill ${sess.closed ? "status-unseen" : "status-mastered"}">${
              sess.closed ? "已归档" : "进行中"
            }</span>
            <span class="muted">${escapeHtml(timeRange)}</span>
          </div>
          <div class="session-sum-right">
            <span class="muted">共 <strong>${total}</strong> 题 · 对 <strong class="text-success">${okCount}</strong> / 错 <strong class="text-danger">${errCount}</strong></span>
            <span class="status-pill ${badgeClass}">${escapeHtml(accStr)}</span>
          </div>
        </summary>
        <div class="session-body"></div>
      `;

      const bodyEl = details.querySelector(".session-body");
      let renderedOnce = false;

      function renderSessionBody() {
        const entriesToShow = filterWrongOnly
          ? sess.entries.filter((e) => !e.correct)
          : sess.entries;

        bodyEl.innerHTML = `
          <div class="session-body-head">
            <div class="muted">${escapeHtml(typeSummaryStr || "暂无分类数据")}</div>
            <div class="btn-row">
              ${
                errCount > 0
                  ? `<button type="button" class="btn ${
                      filterWrongOnly ? "btn-primary" : "btn-outline"
                    } btn-sm" data-sess-filter="wrong">仅看本次错题 (${errCount})</button>`
                  : ""
              }
              <button type="button" class="btn ${
                !filterWrongOnly ? "btn-primary" : "btn-outline"
              } btn-sm" data-sess-filter="all">查看全部 (${total})</button>
              ${
                errCount > 0
                  ? `<button type="button" class="btn btn-outline btn-sm" data-sess-imp="${escapeHtml(
                      sess.id
                    )}">将本次错题导入错题本</button>`
                  : ""
              }
            </div>
          </div>
          <div class="session-entries"></div>
        `;

        const entriesBox = bodyEl.querySelector(".session-entries");
        if (entriesToShow.length === 0) {
          entriesBox.innerHTML = `<div class="muted">本次全部答对，无错题！</div>`;
        } else {
          const frag = document.createDocumentFragment();
          entriesToShow.forEach((entry, idx) => {
            const q = QUESTION_MAP.get(entry.qid);
            if (!q) return;
            const row = document.createElement("div");
            row.className = "session-entry-row";
            row.innerHTML = `
              <div class="mini-row-main">
                <div class="mini-row-title">
                  <span class="${entry.correct ? "text-success" : "text-danger"}">${
              entry.correct ? "✓ 对" : "✕ 错"
            }</span>
                  · #${idx + 1} ${getTypeMeta(q.type).short}第${q.num}题 · ${escapeHtml(
              q.stem.slice(0, 42)
            )}${q.stem.length > 42 ? "…" : ""}
                </div>
                <div class="mini-row-sub">${q.type === "blank" ? "填" : "选"}：${escapeHtml(
              formatShortAnswer(q, entry.chosen)
            )} · 正解：${escapeHtml(formatShortAnswer(q, q.answer))}${
              entry.at ? " · " + formatTime(entry.at) : ""
            }</div>
              </div>
              <button type="button" class="btn btn-outline btn-sm" data-sess-go="${q.id}">重练</button>
            `;
            row.querySelector("[data-sess-go]").addEventListener("click", () => jumpToQuestion(q.id));
            frag.appendChild(row);
          });
          entriesBox.appendChild(frag);
        }

        const wrongBtn = bodyEl.querySelector('[data-sess-filter="wrong"]');
        if (wrongBtn) {
          wrongBtn.addEventListener("click", () => {
            filterWrongOnly = true;
            renderSessionBody();
          });
        }
        const allBtn = bodyEl.querySelector('[data-sess-filter="all"]');
        if (allBtn) {
          allBtn.addEventListener("click", () => {
            filterWrongOnly = false;
            renderSessionBody();
          });
        }
        const impBtn = bodyEl.querySelector("[data-sess-imp]");
        if (impBtn) {
          impBtn.addEventListener("click", () => {
            importWrongFromSessions([impBtn.dataset.sessImp], false);
          });
        }
      }

      details.addEventListener("toggle", () => {
        if (details.open && !renderedOnce) {
          renderedOnce = true;
          renderSessionBody();
        }
      });

      listEl.appendChild(details);
    }
  }

  // 统计视图渲染
  function renderStats() {
    const s = computeGlobalStats();
    $("#st-seen").textContent = `${s.seenCount} / ${s.totalQuestions}`;
    $("#st-seen-pct").textContent = `已完成 ${formatPct(s.seenCount, s.totalQuestions)} · 剩余 ${
      s.unseenCount
    } 题未刷`;

    $("#st-total-attempts").textContent = String(s.totalAttempts);
    $("#st-attempt-split").textContent = `答对 ${s.totalCorrectAttempts} 次 · 答错 ${s.totalWrongAttempts} 次`;

    $("#st-accuracy").textContent = formatPct(s.totalCorrectAttempts, s.totalAttempts);
    $("#st-accuracy-sub").textContent = `首刷准确率：${formatPct(
      s.firstTryCorrect,
      s.seenCount
    )} · 当前掌握率：${formatPct(s.currentMastered, s.seenCount)}`;

    $("#st-wrong-summary").textContent = `${s.activeWrongCount} 待消灭`;
    $("#st-wrong-sub").textContent = `累计曾错 ${s.everWrongCount} 题 · 已消灭 ${s.clearedWrongCount} 题`;

    renderDonutChart(s);
    renderTrendChart();
    renderSectionsChart();
    renderSessionsList();

    const breakdownEl = $("#st-type-breakdown");
    breakdownEl.innerHTML = TYPE_ORDER.map((key) => {
      const label = getTypeMeta(key).label;
      const b = s.byType[key];
      const pct = b.total ? ((b.seen / b.total) * 100).toFixed(1) : "0";
      return `
        <div class="type-bar-box">
          <div class="type-bar-head">
            <span>${label}（${b.seen} / ${b.total}）</span>
            <span>准确率 ${formatPct(b.correctAttempts, b.attempts)}</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          <div class="muted">作答 ${b.attempts} 次 · 当前待消灭错题 ${b.activeWrong} 题</div>
        </div>
      `;
    }).join("");

    // 高频错题 Top 15
    const topWrongEl = $("#st-top-wrong");
    const topWrong = BANK.filter((q) => {
      const r = getRecord(q.id);
      return r && r.wrongCount > 0;
    })
      .sort((a, b) => {
        const ra = getRecord(a.id);
        const rb = getRecord(b.id);
        return rb.wrongCount - ra.wrongCount || a.index - b.index;
      })
      .slice(0, 15);

    if (topWrong.length === 0) {
      topWrongEl.innerHTML = `<div class="muted">暂无答错记录，继续保持！</div>`;
    } else {
      topWrongEl.innerHTML = "";
      for (const q of topWrong) {
        const r = getRecord(q.id);
        const row = document.createElement("div");
        row.className = "mini-row";
        const wrongList = Object.entries(r.wrongChoices || {})
          .map(([ch, c]) => `${formatShortAnswer(q, ch)}×${c}`)
          .join("、");
        row.innerHTML = `
          <div class="mini-row-main">
            <div class="mini-row-title">${getTypeMeta(q.type).short} #${q.num} · ${escapeHtml(
          q.stem.slice(0, 38)
        )}${q.stem.length > 38 ? "…" : ""}</div>
            <div class="mini-row-sub">错 ${r.wrongCount} 次 / 刷 ${r.attempts} 次 · ${
          q.type === "blank" ? "曾错填" : "曾错选"
        }：${escapeHtml(wrongList)} · 正解：${escapeHtml(formatShortAnswer(q, q.answer))}</div>
          </div>
          <button type="button" class="btn btn-outline btn-sm" data-jump-q="${q.id}">重练</button>
        `;
        row.querySelector("[data-jump-q]").addEventListener("click", () => jumpToQuestion(q.id));
        topWrongEl.appendChild(row);
      }
    }

    // 最近作答记录
    const logEl = $("#st-recent-log");
    const logs = state.recentLog.slice(0, 50);
    if (logs.length === 0) {
      logEl.innerHTML = `<div class="muted">暂无作答记录，快去刷第一题吧！</div>`;
    } else {
      logEl.innerHTML = logs
        .map((item) => {
          const q = QUESTION_MAP.get(item.qid);
          if (!q) return "";
          const timeText = item.at ? formatTime(item.at) : "历史记录";
          return `
            <div class="mini-row">
              <div class="mini-row-main">
                <div class="mini-row-title">
                  <span class="${item.correct ? "text-success" : "text-danger"}">${
            item.correct ? "✓ 对" : "✕ 错"
          }</span>
                  · ${getTypeMeta(q.type).short} #${q.num} · ${escapeHtml(
            q.stem.slice(0, 32)
          )}${q.stem.length > 32 ? "…" : ""}
                </div>
                <div class="mini-row-sub">${escapeHtml(timeText)} · 你的作答：${escapeHtml(
            formatShortAnswer(q, item.chosen)
          )} · 正确答案：${escapeHtml(formatShortAnswer(q, q.answer))}</div>
              </div>
            </div>
          `;
        })
        .join("");
    }
  }

  // 题库总览渲染
  function renderBank() {
    const statusFilter = $("#bank-status").value;
    const unitFilter = $("#bank-unit")?.value || "all";
    const typeFilter = $("#bank-type").value;
    const rawQuery = $("#bank-search").value;
    const showAns = $("#bank-show-answers").checked;

    const base = BANK.filter((q) => {
      if (unitFilter !== "all" && String(q.unit) !== String(unitFilter)) return false;
      if (typeFilter !== "all" && q.type !== typeFilter) return false;
      const r = getRecord(q.id);
      const isSeen = Boolean(r && r.attempts > 0);
      const isWrong = Boolean(r && r.inWrongBook);
      const isMastered = isSeen && !isWrong;

      if (statusFilter === "unseen" && isSeen) return false;
      if (statusFilter === "mastered" && !isMastered) return false;
      if (statusFilter === "wrong" && !isWrong) return false;
      return true;
    });

    const { items: filtered, tokens } = searchBankQuestions(rawQuery, base);

    $("#bank-summary-bar").textContent = rawQuery.trim()
      ? `搜到 ${filtered.length} 条匹配题目（共 ${BANK.length} 题）`
      : `当前显示 ${filtered.length} / ${BANK.length} 题`;

    const listEl = $("#bank-list");
    listEl.innerHTML = "";

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="empty-card"><p class="muted">没有找到匹配的题目，换个关键词或题号试试。</p></div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    const expandOptions = showAns || tokens.length > 0;

    for (const q of filtered) {
      const r = getRecord(q.id);
      const isSeen = Boolean(r && r.attempts > 0);
      const isWrong = Boolean(r && r.inWrongBook);

      let statusHtml = `<span class="status-pill status-unseen">未刷</span>`;
      if (isWrong) {
        statusHtml = `<span class="status-pill status-wrong">错题本（错 ${r.wrongCount} 次）</span>`;
      } else if (isSeen) {
        statusHtml = `<span class="status-pill status-mastered">已刷 ${r.attempts} 次 · 准确率 ${formatPct(
          r.correctCount,
          r.attempts
        )}</span>`;
      }

      const ansSet = q.type === "blank" ? new Set() : new Set(q.answer.split(""));
      const optsHtml =
        q.type === "blank"
          ? showAns
            ? `<div class="bank-row-ans">标准答案：${escapeHtml(formatBlankDisplay(q, q.answer))}</div>`
            : ""
          : expandOptions
            ? `<div class="bank-opt-list">${(q.options || [])
                .map((o) => {
                  const isRight = showAns && ansSet.has(o.key);
                  return `<div class="search-opt-item ${isRight ? "is-correct" : ""}">
                    <span><strong>${escapeHtml(o.key)}.</strong> ${highlightText(o.text, tokens)}</span>
                    ${isRight ? '<span class="wb-opt-tag text-success">✓</span>' : ""}
                  </div>`;
                })
                .join("")}</div>`
            : "";

      const row = document.createElement("div");
      row.className = "bank-row";
      row.innerHTML = `
        <div class="bank-row-main">
          <div class="bank-row-head">
            ${renderTypeTagHtml(q.type, false)}
            <strong>第 ${q.num} 题</strong>
            ${renderUnitBadgeHtml(q)}
            ${formatMergedBadgeHtml(q)}
            ${statusHtml}
          </div>
          <div class="bank-row-stem">${highlightText(q.stem, tokens)}</div>
          ${optsHtml}
          ${
            showAns && q.type !== "blank"
              ? `<div class="bank-row-ans">参考答案：${escapeHtml(formatShortAnswer(q, q.answer))}</div>`
              : ""
          }
        </div>
        <button type="button" class="btn btn-outline btn-sm" data-bank-go="${q.id}">去练这题</button>
      `;
      row.querySelector("[data-bank-go]").addEventListener("click", () => jumpToQuestion(q.id));
      frag.appendChild(row);
    }

    listEl.appendChild(frag);
  }

  function renderGlobalSearch() {
    const rawQuery = $("#global-search-input").value;
    const typeFilter = $("#global-search-type").value;
    const showAns = $("#global-search-show-ans").checked;
    const metaEl = $("#global-search-meta");
    const resultsEl = $("#global-search-results");

    const trimmed = rawQuery.trim();
    const baseList =
      typeFilter === "all" ? BANK : BANK.filter((q) => q.type === typeFilter);

    if (!trimmed) {
      metaEl.textContent = `共 ${baseList.length} 题可搜 · 支持关键词或题号`;
      const recentWrong = BANK.filter((q) => {
        const r = getRecord(q.id);
        return r && r.inWrongBook && (typeFilter === "all" || q.type === typeFilter);
      }).slice(0, 6);

      if (recentWrong.length === 0) {
        resultsEl.innerHTML = `
          <div class="empty-card">
            <p class="muted">输入关键词（如 <code>民法典</code>、<code>不伤害原则</code>、<code>职业倦怠</code>）或直接输题号（如 <code>判断12</code>、<code>填空5</code>、<code>习题4 #5</code>）即可秒搜全题库。</p>
          </div>
        `;
        return;
      }

      metaEl.textContent = `输入关键词或题号即时搜题（下方先展示 ${recentWrong.length} 道待消灭错题）`;
      renderSearchCards(recentWrong, [], showAns, resultsEl);
      return;
    }

    const { items, tokens } = searchBankQuestions(trimmed, baseList);
    const maxRender = 80;
    const slice = items.slice(0, maxRender);
    metaEl.textContent =
      items.length > maxRender
        ? `共命中 ${items.length} 题，已展示前 ${maxRender} 题`
        : `共命中 ${items.length} 题`;

    if (slice.length === 0) {
      resultsEl.innerHTML = `<div class="empty-card"><p class="muted">未找到包含“${escapeHtml(
        trimmed
      )}”的题目，可尝试缩短关键词或切换题型。</p></div>`;
      return;
    }

    renderSearchCards(slice, tokens, showAns, resultsEl);
  }

  function renderSearchCards(items, tokens, showAns, container) {
    container.innerHTML = "";
    const frag = document.createDocumentFragment();

    for (const q of items) {
      const rec = getRecord(q.id);
      const isSeen = Boolean(rec && rec.attempts > 0);
      const isWrong = Boolean(rec && rec.inWrongBook);
      const ansSet = q.type === "blank" ? new Set() : new Set(q.answer.split(""));
      const wrongKeysSet =
        q.type === "blank"
          ? new Set()
          : new Set(
              Object.keys(rec?.wrongChoices || {}).flatMap((s) =>
                /^[A-Za-z]+$/.test(s) ? s.split("") : []
              )
            );

      let statusHtml = `<span class="status-pill status-unseen">未刷</span>`;
      if (isWrong) {
        statusHtml = `<span class="status-pill status-wrong">错题本 · 错 ${rec.wrongCount} 次</span>`;
      } else if (isSeen) {
        statusHtml = `<span class="status-pill status-mastered">已刷 ${rec.attempts} 次 · 准确率 ${formatPct(
          rec.correctCount,
          rec.attempts
        )}</span>`;
      }

      const optsHtml =
        q.type === "blank"
          ? showAns
            ? `<div class="wb-blank-box"><div class="wb-blank-box-label">标准答案</div><div class="wb-blank-box-val">${highlightText(
                formatBlankDisplay(q, q.answer),
                tokens
              )}</div></div>`
            : ""
          : `<div class="search-opt-list">${(q.options || [])
              .map((opt) => {
                const isAns = showAns && ansSet.has(opt.key);
                const wasWrong = showAns && wrongKeysSet.has(opt.key) && !ansSet.has(opt.key);
                const cls = isAns
                  ? "search-opt-item is-correct"
                  : wasWrong
                    ? "search-opt-item is-wrong-chosen"
                    : "search-opt-item";
                const flag = isAns
                  ? `<span class="wb-opt-tag text-success">正解</span>`
                  : wasWrong
                    ? `<span class="wb-opt-tag text-danger">曾错选</span>`
                    : "";
                return `
                  <div class="${cls}">
                    <span><strong>${escapeHtml(opt.key)}.</strong> ${highlightText(opt.text, tokens)}</span>
                    ${flag}
                  </div>
                `;
              })
              .join("")}</div>`;

      const card = document.createElement("div");
      card.className = "search-result-card";
      card.innerHTML = `
        <div class="search-result-head">
          <div class="search-result-head-left">
            ${renderTypeTagHtml(q.type, false)}
            <strong>第 ${q.num} 题</strong>
            ${renderUnitBadgeHtml(q)}
            ${formatMergedBadgeHtml(q)}
            ${statusHtml}
            ${
              showAns && q.type !== "blank"
                ? `<span class="muted">答案：<strong>${escapeHtml(formatShortAnswer(q, q.answer))}</strong></span>`
                : ""
            }
          </div>
          <div class="search-result-actions">
            <button type="button" class="btn btn-outline btn-sm" data-sr-wb="${q.id}">
              ${isWrong ? "移出错题本" : "加入错题本"}
            </button>
            <button type="button" class="btn btn-primary btn-sm" data-sr-go="${q.id}">去刷这题</button>
          </div>
        </div>
        <div class="search-result-stem">${highlightText(q.stem, tokens)}</div>
        ${optsHtml}
        ${q.tip ? `<div class="q-tip-box">${highlightText(q.tip, tokens)}</div>` : ""}
        ${rec?.note ? `<div class="muted">个人笔记：${highlightText(rec.note, tokens)}</div>` : ""}
      `;

      card.querySelector("[data-sr-go]").addEventListener("click", () => {
        $("#search-modal").hidden = true;
        jumpToQuestion(q.id);
      });

      card.querySelector("[data-sr-wb]").addEventListener("click", () => {
        const r = ensureRecord(q.id);
        r.inWrongBook = !r.inWrongBook;
        if (r.inWrongBook) {
          r.everWrong = true;
          r.correctStreak = 0;
        }
        saveState();
        updateHeaderAndBanner();
        renderGlobalSearch();
        showToast(r.inWrongBook ? "已加入错题本" : "已标为掌握并移出错题本");
      });

      frag.appendChild(card);
    }

    container.appendChild(frag);
  }

  // ========== Anki 记忆曲线间隔重复系统 (SM-2) ==========
  const ANKI_DAY_MIN = 1440;
  const ANKI_LEARN_AHEAD_MIN = 20;

  function getTodayKey() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function ensureAnkiToday() {
    if (!state.ankiStats || typeof state.ankiStats !== "object") {
      state.ankiStats = { todayDate: "", todayCount: 0, totalReviews: 0 };
    }
    const today = getTodayKey();
    if (state.ankiStats.todayDate !== today) {
      state.ankiStats.todayDate = today;
      state.ankiStats.todayCount = 0;
    }
  }

  function createDefaultSrsCard() {
    return {
      status: "new",
      reps: 0,
      lapses: 0,
      ease: 2.5,
      intervalMin: 0,
      dueAt: 0,
      lastReviewedAt: 0,
      totalReviews: 0,
    };
  }

  function getSrsCard(qid) {
    if (!state.srs || !state.srs[qid]) return createDefaultSrsCard();
    return { ...createDefaultSrsCard(), ...state.srs[qid] };
  }

  function formatIntervalLabel(minutes) {
    const m = Math.max(1, Math.round(minutes));
    if (m < 60) return `${m}分钟`;
    if (m < ANKI_DAY_MIN) return `${Math.round(m / 60)}小时`;
    const days = m / ANKI_DAY_MIN;
    if (days < 30) return `${Math.round(days)}天`;
    return `${(days / 30).toFixed(1).replace(/\.0$/, "")}个月`;
  }

  function computeNextSrs(prevCard, rating, now = Date.now()) {
    const prev = { ...createDefaultSrsCard(), ...(prevCard || {}) };
    let { status, reps, lapses, ease, intervalMin, totalReviews } = prev;
    ease = Number.isFinite(ease) ? ease : 2.5;
    intervalMin = Number.isFinite(intervalMin) ? intervalMin : 0;

    if (rating === "again") {
      intervalMin = 1;
      reps = 0;
      if (status === "review") lapses += 1;
      ease = Math.max(1.3, Number((ease - 0.2).toFixed(2)));
      status = status === "new" ? "learning" : "relearning";
    } else if (rating === "hard") {
      if (status === "review") {
        intervalMin = Math.max(720, Math.round(intervalMin * 1.2));
        ease = Math.max(1.3, Number((ease - 0.15).toFixed(2)));
      } else {
        intervalMin = 6;
        status = status === "relearning" ? "relearning" : "learning";
      }
    } else if (rating === "good") {
      if (status === "new") {
        intervalMin = 10;
        reps = 1;
        status = "learning";
      } else if (status === "learning" || status === "relearning") {
        intervalMin = ANKI_DAY_MIN;
        reps = Math.max(1, reps + 1);
        status = "review";
      } else {
        intervalMin = Math.max(ANKI_DAY_MIN, Math.round(intervalMin * ease));
        reps += 1;
        status = "review";
      }
    } else if (rating === "easy") {
      ease = Math.min(3.0, Number((ease + 0.15).toFixed(2)));
      if (status === "review") {
        intervalMin = Math.max(4 * ANKI_DAY_MIN, Math.round(intervalMin * ease * 1.3));
        reps += 1;
      } else {
        intervalMin = 4 * ANKI_DAY_MIN;
        reps = Math.max(2, reps + 1);
        status = "review";
      }
    }

    totalReviews += 1;
    return {
      status,
      reps,
      lapses,
      ease,
      intervalMin,
      dueAt: now + intervalMin * 60 * 1000,
      lastReviewedAt: now,
      totalReviews,
    };
  }

  function computeRetentionPct(card, now = Date.now()) {
    if (!card || card.status === "new" || !card.lastReviewedAt || !card.intervalMin) {
      return null;
    }
    const elapsedDays = Math.max(0, (now - card.lastReviewedAt) / (ANKI_DAY_MIN * 60 * 1000));
    const stabilityDays = Math.max(1 / ANKI_DAY_MIN, card.intervalMin / ANKI_DAY_MIN);
    const r = 100 / (1 + elapsedDays / (9 * stabilityDays));
    return Math.max(1, Math.min(100, Math.round(r)));
  }

  function getAnkiDeckPool() {
    const deck = state.settings.ankiDeck || "activeWrong";
    const unitFilter = state.settings.ankiUnitFilter || "all";
    const typeFilter = state.settings.ankiTypeFilter || "all";
    return BANK.filter((q) => {
      if (unitFilter !== "all" && String(q.unit) !== String(unitFilter)) return false;
      if (typeFilter !== "all" && q.type !== typeFilter) return false;
      const r = getRecord(q.id);
      if (deck === "activeWrong") return Boolean(r && r.inWrongBook);
      if (deck === "everWrong") return Boolean(r && (r.everWrong || r.inWrongBook));
      return true;
    });
  }

  function getAnkiQueue(cramAhead = false, now = Date.now()) {
    const pool = getAnkiDeckPool();
    const learnDue = [];
    const learnSoon = [];
    const reviewDue = [];
    const newCards = [];
    const futureReview = [];

    for (const q of pool) {
      const card = getSrsCard(q.id);
      if (card.status === "new") {
        newCards.push({ q, card });
      } else if (card.status === "learning" || card.status === "relearning") {
        if (card.dueAt <= now) {
          learnDue.push({ q, card });
        } else {
          learnSoon.push({ q, card });
        }
      } else if (card.dueAt <= now) {
        reviewDue.push({ q, card });
      } else {
        futureReview.push({ q, card });
      }
    }

    if (state.settings.ankiOrder === "random") {
      const rankMap = ensureAnkiRandomRankMap();
      const byRand = (a, b) => (rankMap.get(a.q.id) ?? a.q.index) - (rankMap.get(b.q.id) ?? b.q.index);
      learnDue.sort(byRand);
      learnSoon.sort(byRand);
      reviewDue.sort(byRand);
      futureReview.sort(byRand);
      newCards.sort(byRand);
    } else {
      learnDue.sort((a, b) => a.card.dueAt - b.card.dueAt);
      learnSoon.sort((a, b) => a.card.dueAt - b.card.dueAt);
      reviewDue.sort((a, b) => a.card.dueAt - b.card.dueAt);
      futureReview.sort((a, b) => a.card.dueAt - b.card.dueAt);
      newCards.sort((a, b) => {
        const ra = getRecord(a.q.id)?.wrongCount || 0;
        const rb = getRecord(b.q.id)?.wrongCount || 0;
        return rb - ra || a.q.index - b.q.index;
      });
    }

    const learnAheadThreshold = now + ANKI_LEARN_AHEAD_MIN * 60 * 1000;
    const learnAheadCards = learnSoon.filter((item) => item.card.dueAt <= learnAheadThreshold);

    const queueItems = [...learnDue, ...reviewDue, ...newCards, ...learnAheadCards];
    let finalQueue = queueItems;
    if (finalQueue.length === 0 && cramAhead) {
      finalQueue = [...learnSoon, ...futureReview];
    }

    const learningTotal = learnDue.length + learnSoon.length;
    const counts = {
      poolTotal: pool.length,
      newCount: newCards.length,
      learnCount: learningTotal,
      dueCount: reviewDue.length,
      dueTotal: newCards.length + learningTotal + reviewDue.length,
    };

    const allScheduled = [...learnSoon, ...futureReview].sort((a, b) => a.card.dueAt - b.card.dueAt);
    const nextDueAt = allScheduled.length > 0 ? allScheduled[0].card.dueAt : 0;

    return { pool, queue: finalQueue, counts, nextDueAt };
  }

  function formatClozeStemHtml(stem) {
    const escaped = escapeHtml(stem);
    return escaped
      .replace(/_{2,}/g, '<span class="anki-cloze">……</span>')
      .replace(/[（(]\s*[）)]/g, '<span class="anki-cloze">……</span>');
  }

  function renderAnkiForecast(pool) {
    const grid = $("#anki-forecast-grid");
    const sub = $("#anki-forecast-sub");
    if (!grid) return;

    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const dayMs = 24 * 60 * 60 * 1000;
    const buckets = Array.from({ length: 7 }, (_, i) => ({
      dayIdx: i,
      label: i === 0 ? "今天到期" : i === 1 ? "明天" : `+${i}天`,
      count: 0,
    }));

    for (const q of pool) {
      const card = getSrsCard(q.id);
      if (card.status === "new") continue;
      if (card.dueAt <= now) {
        buckets[0].count += 1;
        continue;
      }
      const diffDays = Math.floor((card.dueAt - startOfToday.getTime()) / dayMs);
      if (diffDays >= 0 && diffDays < 7) {
        buckets[diffDays].count += 1;
      }
    }

    if (sub) {
      sub.textContent = `当前卡组共 ${pool.length} 题`;
    }
    grid.innerHTML = buckets
      .map(
        (b) => `
          <div class="forecast-cell ${b.count > 0 ? "has-due" : ""}">
            <span class="forecast-day">${b.label}</span>
            <span class="forecast-cnt">${b.count}</span>
          </div>
        `
      )
      .join("");
  }

  function renderAnki() {
    ensureAnkiToday();
    $("#anki-deck-select").value = state.settings.ankiDeck || "activeWrong";
    const ankiUnitSel = $("#anki-unit-filter");
    if (ankiUnitSel) ankiUnitSel.value = state.settings.ankiUnitFilter || "all";
    $("#anki-type-filter").value = state.settings.ankiTypeFilter || "all";
    const ankiOrderEl = $("#anki-order");
    if (ankiOrderEl) ankiOrderEl.value = state.settings.ankiOrder || "smart";
    const ankiShuffleChk = $("#anki-shuffle-options");
    if (ankiShuffleChk) {
      const checked = Boolean(state.settings.shuffleOptions);
      ankiShuffleChk.checked = checked;
      ankiShuffleChk.closest(".toggle-chip")?.classList.toggle("is-checked", checked);
    }
    const ankiReshuffleBtn = $("#btn-anki-reshuffle");
    if (ankiReshuffleBtn) {
      const anyAnkiShuffled = state.settings.ankiOrder === "random" || Boolean(state.settings.shuffleOptions);
      ankiReshuffleBtn.textContent = anyAnkiShuffled ? "重新洗牌" : "一键乱序";
      ankiReshuffleBtn.classList.toggle("is-active", anyAnkiShuffled);
    }
    $("#anki-show-options").checked = state.settings.ankiShowOptions !== false;
    $("#anki-auto-master").checked = state.settings.ankiAutoMasterEasy !== false;

    const now = Date.now();
    const info = getAnkiQueue(ankiCramAhead, now);
    $("#anki-cnt-new").textContent = String(info.counts.newCount);
    $("#anki-cnt-learn").textContent = String(info.counts.learnCount);
    $("#anki-cnt-due").textContent = String(info.counts.dueCount);
    $("#anki-today-count").textContent = String(state.ankiStats.todayCount || 0);
    $("#btn-anki-undo").disabled = ankiUndoStack.length === 0;

    renderAnkiForecast(info.pool);

    const cardEl = $("#anki-card");
    const emptyEl = $("#anki-empty");

    if (info.queue.length === 0) {
      ankiCurrentQid = null;
      ankiRevealed = false;
      ankiGuessChoice = null;
      cardEl.hidden = true;
      emptyEl.hidden = false;
      renderAnkiEmptyState(info, now);
      return;
    }

    if (!ankiCurrentQid || !info.queue.some((item) => item.q.id === ankiCurrentQid)) {
      ankiCurrentQid = info.queue[0].q.id;
      ankiRevealed = false;
      ankiGuessChoice = null;
    }

    cardEl.hidden = false;
    emptyEl.hidden = true;

    const q = QUESTION_MAP.get(ankiCurrentQid);
    const rec = getRecord(q.id);
    const card = getSrsCard(q.id);

    const meta = getTypeMeta(q.type);
    const typeTag = $("#anki-type-tag");
    typeTag.textContent = meta.label;
    typeTag.className = `q-type-tag ${meta.cls}`.trim();
    $("#anki-num-tag").textContent = `${meta.short} 第 ${q.num} 题`;

    const ankiUnitBadge = $("#anki-unit-badge");
    if (ankiUnitBadge) {
      const u = UNIT_META[q.unit];
      ankiUnitBadge.hidden = !u;
      if (u) {
        ankiUnitBadge.textContent = q.sourceLabel || u.short;
        ankiUnitBadge.title = `${u.fullName} · ${q.sourceLabel || ""}`;
      }
    }

    const mergedBadge = $("#anki-merged-badge");
    if (Array.isArray(q.mergedSources) && q.mergedSources.length > 0) {
      mergedBadge.hidden = false;
      mergedBadge.textContent = `已合并重复 ${q.mergedSources.join("、")}`;
    } else {
      mergedBadge.hidden = true;
    }

    const srsPill = $("#anki-srs-pill");
    if (card.status === "new") {
      srsPill.textContent = "新卡 · 首次记忆";
    } else if (card.status === "learning" || card.status === "relearning") {
      srsPill.textContent = `学习中 · 已复习 ${card.totalReviews} 次`;
    } else {
      srsPill.textContent = `复习阶段 · 间隔 ${formatIntervalLabel(card.intervalMin)}`;
    }

    const histTag = $("#anki-history-tag");
    histTag.classList.remove("has-wrong", "is-mastered");
    if (rec && rec.wrongCount > 0) {
      histTag.textContent = `刷题错 ${rec.wrongCount} 次 / 共 ${rec.attempts} 次`;
      if (rec.inWrongBook) histTag.classList.add("has-wrong");
    } else if (rec && rec.attempts > 0) {
      histTag.textContent = `刷题对 ${rec.correctCount} 次`;
      histTag.classList.add("is-mastered");
    } else {
      histTag.textContent = "未刷过";
    }

    const retRow = $("#anki-retention-row");
    const retention = computeRetentionPct(card, now);
    if (card.status !== "new") {
      retRow.hidden = false;
      retRow.innerHTML = `
        <span>当前记忆保持率估算：<strong>${retention !== null ? retention + "%" : "—"}</strong></span>
        <span>· 难度系数 Ease：<strong>${Math.round(card.ease * 100)}%</strong></span>
        <span>· 遗忘次数：<strong>${card.lapses}</strong></span>
        ${ankiCramAhead ? `<span class="text-danger">· 考前提前加练模式</span>` : ""}
      `;
    } else {
      retRow.hidden = true;
    }

    $("#anki-stem").innerHTML = formatClozeStemHtml(q.stem);

    const optList = $("#anki-options-list");
    optList.innerHTML = "";
    const showOptions = q.type !== "blank" && state.settings.ankiShowOptions !== false;
    const displayOptions = showOptions ? getAnkiDisplayOptions(q) : [];
    const revealHint = $("#anki-reveal-hint");
    if (revealHint) {
      revealHint.textContent =
        q.type === "blank"
          ? "填空题：先在心里默背答案，再按 Space 翻面核对"
          : "先回忆再翻面；若开启显示选项，点选项也可直接翻面核对";
    }
    if (showOptions) {
      optList.hidden = false;
      const ansSet = new Set(q.answer.split(""));
      for (const opt of displayOptions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "option-btn";
        btn.dataset.key = opt.origKey;
        btn.dataset.displayKey = opt.displayKey;
        const isGuessed = ankiGuessChoice === opt.origKey;
        let flag = "";
        if (ankiRevealed) {
          btn.disabled = true;
          if (ansSet.has(opt.origKey)) {
            btn.classList.add("is-correct");
            flag = `<span class="option-flag text-success">正确答案</span>`;
          } else if (isGuessed) {
            btn.classList.add("is-wrong");
            flag = `<span class="option-flag text-danger">刚才默选</span>`;
          }
        }
        btn.innerHTML = `
          <span class="option-key">${escapeHtml(opt.displayKey)}</span>
          <span class="option-text">${escapeHtml(opt.text)}</span>
          ${flag}
        `;
        if (!ankiRevealed) {
          btn.addEventListener("click", () => {
            ankiGuessChoice = opt.origKey;
            ankiRevealed = true;
            renderAnki();
          });
        }
        optList.appendChild(btn);
      }
    } else {
      optList.hidden = true;
    }

    $("#anki-reveal-row").hidden = ankiRevealed;
    const backEl = $("#anki-back");
    if (!ankiRevealed) {
      backEl.hidden = true;
      return;
    }

    backEl.hidden = false;
    if (q.type === "blank") {
      $("#anki-answer-hero").innerHTML = `
        <div class="anki-answer-hero-label">标准答案${q.unorderedBlanks ? "（多空顺序不限）" : ""}</div>
        <div class="anki-answer-hero-val">${escapeHtml(formatBlankDisplay(q, q.answer))}</div>
      `;
    } else {
      const isAnkiShuffled =
        showOptions &&
        canShuffleQuestionOptions(q) &&
        Boolean(state.settings.shuffleOptions) &&
        displayOptions.some((o) => o.displayKey !== o.origKey);
      const dispAns = isAnkiShuffled
        ? mapOrigChoiceToDisplayKeys(q, displayOptions, q.answer)
        : formatShortAnswer(q, q.answer);
      const origNote = isAnkiShuffled && dispAns !== q.answer ? ` / 原卷 ${q.answer}` : "";
      const heroVal = isAnkiShuffled
        ? formatDisplayChoiceWithText(q, displayOptions, q.answer)
        : formatChoiceWithText(q, q.answer);
      $("#anki-answer-hero").innerHTML = `
        <div class="anki-answer-hero-label">正确答案（${escapeHtml(dispAns)}${escapeHtml(origNote)}）</div>
        <div class="anki-answer-hero-val">${escapeHtml(heroVal)}</div>
      `;
    }

    const guessBanner = $("#anki-guess-banner");
    if (ankiGuessChoice && q.type !== "blank") {
      const isAnkiShuffled =
        showOptions &&
        canShuffleQuestionOptions(q) &&
        Boolean(state.settings.shuffleOptions) &&
        displayOptions.some((o) => o.displayKey !== o.origKey);
      const guessOk =
        q.answer.includes(ankiGuessChoice) &&
        (q.type === "single" || q.type === "judge" || q.answer === ankiGuessChoice);
      const dispGuess = isAnkiShuffled
        ? mapOrigChoiceToDisplayKeys(q, displayOptions, ankiGuessChoice)
        : formatShortAnswer(q, ankiGuessChoice);
      const dispGuessText = isAnkiShuffled
        ? formatDisplayChoiceWithText(q, displayOptions, ankiGuessChoice)
        : formatChoiceWithText(q, ankiGuessChoice);
      guessBanner.hidden = false;
      guessBanner.className = `anki-guess-banner ${guessOk ? "is-correct" : "is-wrong"}`;
      guessBanner.textContent = guessOk
        ? `✓ 你刚才默选了 ${dispGuess}，方向正确！`
        : `✕ 你刚才默选了 ${dispGuess}（${dispGuessText}），注意对照正解`;
    } else {
      guessBanner.hidden = true;
    }

    const wrongChoices = Object.entries(rec?.wrongChoices || {});
    $("#anki-wrong-compare").innerHTML =
      wrongChoices.length > 0
        ? `<div class="wrong-chip-row"><span>防踩坑 · ${
            q.type === "blank" ? "曾错填" : "曾错选"
          }：</span>${wrongChoices
            .map(
              ([ch, cnt]) =>
                `<span class="wrong-chip">${escapeHtml(
                  q.type === "blank"
                    ? formatBlankDisplay(q, ch)
                    : q.type === "judge"
                      ? formatShortAnswer(q, ch)
                      : `${ch}（${formatChoiceWithText(q, ch)}）`
                )}×${cnt}</span>`
            )
            .join("")}</div>`
        : `<div class="muted">暂无刷题错误记录 · 请根据回忆熟练度评分</div>`;

    const tipBox = $("#anki-tip-box");
    if (q.tip) {
      tipBox.hidden = false;
      tipBox.textContent = q.tip;
    } else {
      tipBox.hidden = true;
    }

    $("#anki-note-input").value = rec?.note || "";

    // 实时预览 4 档下一次复习间隔
    for (const rKey of ["again", "hard", "good", "easy"]) {
      const next = computeNextSrs(card, rKey, now);
      $(`#anki-iv-${rKey}`).textContent = formatIntervalLabel(next.intervalMin);
    }

    $("#btn-anki-toggle-wb").textContent =
      rec && rec.inWrongBook ? "标为已掌握（移出错题本 M）" : "留在/加入错题本（M）";
  }

  function renderAnkiEmptyState(info, now) {
    const titleEl = $("#anki-empty-title");
    const descEl = $("#anki-empty-desc");
    const actionsEl = $("#anki-empty-actions");
    actionsEl.innerHTML = "";

    if (info.counts.poolTotal === 0) {
      titleEl.textContent = "当前卡组没有卡片";
      descEl.textContent =
        state.settings.ankiDeck === "activeWrong"
          ? "当前待消灭错题本是空的！你可以切换「全部历史曾错题」或「全部题库」继续用记忆曲线巩固。"
          : "当前筛选条件下没有题目，请调整题型或卡组。";

      const bEver = document.createElement("button");
      bEver.type = "button";
      bEver.className = "btn btn-primary";
      bEver.textContent = "切换到「全部历史曾错题」";
      bEver.onclick = () => {
        state.settings.ankiDeck = "everWrong";
        ankiCramAhead = false;
        saveState();
        renderAnki();
      };
      actionsEl.appendChild(bEver);

      const bAll = document.createElement("button");
      bAll.type = "button";
      bAll.className = "btn btn-outline";
      bAll.textContent = "切换到「全部题库」";
      bAll.onclick = () => {
        state.settings.ankiDeck = "all";
        ankiCramAhead = false;
        saveState();
        renderAnki();
      };
      actionsEl.appendChild(bAll);
      return;
    }

    const waitMin = info.nextDueAt > now ? (info.nextDueAt - now) / 60000 : 1;
    titleEl.textContent = "太赞了！今日到期错题已全部完成记忆循环";
    descEl.textContent = `今日已背 ${state.ankiStats.todayCount || 0} 张闪卡。最近一张卡片将在 ${formatIntervalLabel(
      waitMin
    )} 后按遗忘曲线到期；如果临近考试，也可以直接提前加练。`;

    const bCram = document.createElement("button");
    bCram.type = "button";
    bCram.className = "btn btn-primary";
    bCram.textContent = `提前突击下一批（共 ${info.counts.poolTotal} 题）`;
    bCram.onclick = () => {
      ankiCramAhead = true;
      renderAnki();
    };
    actionsEl.appendChild(bCram);
  }

  function rateCurrentAnkiCard(rating) {
    if (!ankiCurrentQid || !ankiRevealed) return;
    const qid = ankiCurrentQid;
    const now = Date.now();
    ensureAnkiToday();

    if (!state.srs || typeof state.srs !== "object") state.srs = {};
    const prevSrs = state.srs[qid] ? { ...state.srs[qid] } : null;
    const prevRec = getRecord(qid);
    const prevInWrongBook = Boolean(prevRec && prevRec.inWrongBook);
    const prevAnkiStats = { ...state.ankiStats };

    ankiUndoStack.push({ qid, prevSrs, prevInWrongBook, prevAnkiStats });
    if (ankiUndoStack.length > 30) ankiUndoStack.shift();

    const prevCard = getSrsCard(qid);
    const nextCard = computeNextSrs(prevCard, rating, now);
    state.srs[qid] = nextCard;

    state.ankiStats.todayCount += 1;
    state.ankiStats.totalReviews += 1;

    let autoMastered = false;
    if (
      rating === "easy" &&
      state.settings.ankiAutoMasterEasy !== false &&
      prevRec &&
      prevRec.inWrongBook &&
      nextCard.totalReviews >= 2
    ) {
      prevRec.inWrongBook = false;
      autoMastered = true;
    }

    ankiCurrentQid = null;
    ankiRevealed = false;
    ankiGuessChoice = null;
    resetAnkiOptionCache();

    saveState();
    updateHeaderAndBanner();
    renderAnki();
    if (autoMastered) {
      showToast("已按「简单」熟练记住，自动移出待消灭错题本");
    }
  }

  function undoLastAnkiRating() {
    if (ankiUndoStack.length === 0) return;
    const snap = ankiUndoStack.pop();
    if (!state.srs) state.srs = {};
    if (snap.prevSrs) {
      state.srs[snap.qid] = snap.prevSrs;
    } else {
      delete state.srs[snap.qid];
    }
    if (snap.prevInWrongBook) {
      const rec = ensureRecord(snap.qid);
      rec.inWrongBook = true;
    } else if (state.records[snap.qid]) {
      state.records[snap.qid].inWrongBook = false;
    }
    state.ankiStats = snap.prevAnkiStats;
    ankiCurrentQid = snap.qid;
    ankiRevealed = true;
    ankiGuessChoice = null;
    resetAnkiOptionCache();

    saveState();
    updateHeaderAndBanner();
    renderAnki();
    showToast("已撤回上一张闪卡评分");
  }

  function switchView(viewName) {
    activeView = viewName;
    $$(".nav-tab[data-view]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.view === viewName);
    });
    $$(".view").forEach((v) => {
      v.classList.toggle("is-active", v.id === `view-${viewName}`);
    });

    if (viewName === "practice") {
      buildQueue(true);
      renderPractice();
    } else if (viewName === "wrongbook") {
      renderWrongBook();
    } else if (viewName === "anki") {
      renderAnki();
    } else if (viewName === "stats") {
      renderStats();
    } else if (viewName === "bank") {
      renderBank();
    }
  }

  function exportProgressJson() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json;charset=utf-8" });
    const d = new Date();
    const fname = `劳动教育刷题进度-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(
      d.getDate()
    ).padStart(2, "0")}.json`;
    triggerDownload(blob, fname);
    showToast("已导出 JSON 进度备份");
  }

  function exportWrongBookMarkdown() {
    const items = BANK.filter((q) => {
      const r = getRecord(q.id);
      return r && (r.inWrongBook || r.everWrong);
    });
    if (items.length === 0) {
      showToast("当前没有可导出的错题");
      return;
    }

    const lines = [
      "# 劳动教育个人错题本",
      "",
      `- 导出时间：${new Date().toLocaleString("zh-CN")}`,
      `- 收录错题数：${items.length} 题（含待消灭 ${
        items.filter((q) => getRecord(q.id).inWrongBook).length
      } 题）`,
      "",
    ];

    for (const q of items) {
      const r = getRecord(q.id);
      const wrongDetails = Object.entries(r.wrongChoices || {})
        .map(([ch, c]) =>
          q.type === "blank"
            ? `${formatBlankDisplay(q, ch)}×${c}`
            : q.type === "judge"
              ? `${formatShortAnswer(q, ch)}×${c}`
              : `${ch}（${formatChoiceWithText(q, ch)}）×${c}`
        )
        .join("； ");
      const meta = getTypeMeta(q.type);
      lines.push(
        `## ${meta.short} 第 ${q.num} 题 · ${q.sourceLabel || ""}（${r.inWrongBook ? "待消灭" : "已消灭"}）`
      );
      lines.push("");
      lines.push(q.stem);
      lines.push("");
      if (q.type !== "blank") {
        for (const opt of q.options || []) {
          lines.push(`- ${opt.key}. ${opt.text}`);
        }
        lines.push("");
      }
      lines.push(`- **${q.type === "blank" ? "曾错填" : "曾错选"}**：${wrongDetails || "—"}`);
      lines.push(
        `- **正确答案**：${
          q.type === "blank"
            ? formatBlankDisplay(q, q.answer)
            : q.type === "judge"
              ? formatShortAnswer(q, q.answer)
              : `${q.answer}（${formatChoiceWithText(q, q.answer)}）`
        }`
      );
      lines.push(
        `- **记忆数据**：刷过 ${r.attempts} 次，错 ${r.wrongCount} 次，准确率 ${formatPct(
          r.correctCount,
          r.attempts
        )}`
      );
      if (q.tip) lines.push(`- **口径/解析**：${q.tip}`);
      if (r.note) lines.push(`- **个人笔记**：${r.note}`);
      lines.push("");
    }

    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    triggerDownload(blob, "劳动教育个人错题本.md");
    showToast(`已导出 ${items.length} 道错题到 Markdown`);
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function showToast(msg) {
    const box = $("#toast-container");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3000);
  }

  function bindEvents() {
    // 导航
    $$(".nav-tab[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    // 主题切换
    $("#btn-theme-toggle").addEventListener("click", () => {
      state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
      applyTheme();
      saveState();
    });

    // 刷题控制栏
    $$(".seg-btn[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => switchPracticeMode(btn.dataset.mode));
    });

    $("#practice-unit-filter").addEventListener("change", (e) => {
      reviewCursor = null;
      singlePracticeMode = false;
      state.settings.unitFilter = e.target.value;
      submittedThisTurn = false;
      lastTurnResult = null;
      selectedKeys = new Set();
      blankInputValues = [];
      currentQid = null;
      resetPracticeOptionCache();
      saveState();
      buildQueue(false);
      renderPractice();
    });

    $("#practice-type-filter").addEventListener("change", (e) => {
      reviewCursor = null;
      singlePracticeMode = false;
      state.settings.typeFilter = e.target.value;
      submittedThisTurn = false;
      lastTurnResult = null;
      selectedKeys = new Set();
      blankInputValues = [];
      currentQid = null;
      resetPracticeOptionCache();
      saveState();
      buildQueue(false);
      renderPractice();
    });

    $("#practice-order").addEventListener("change", (e) => {
      reviewCursor = null;
      singlePracticeMode = false;
      state.settings.order = e.target.value;
      randomSeedCache = [];
      resetPracticeOptionCache();
      saveState();
      buildQueue(false, false);
      renderPractice();
    });

    $("#practice-shuffle-options").addEventListener("change", (e) => {
      state.settings.shuffleOptions = e.target.checked;
      if (!submittedThisTurn) {
        resetPracticeOptionCache();
      }
      saveState();
      renderPractice();
      showToast(state.settings.shuffleOptions ? "已开启选项打乱（本题及后续生效）" : "已恢复原卷选项顺序");
    });

    $("#btn-practice-reshuffle").addEventListener("click", () => {
      reviewCursor = null;
      singlePracticeMode = false;
      const enabledNow = state.settings.order !== "random" && !state.settings.shuffleOptions;
      if (enabledNow) {
        state.settings.order = "random";
        state.settings.shuffleOptions = true;
      }
      randomSeedCache = [];
      resetPracticeOptionCache();
      submittedThisTurn = false;
      lastTurnResult = null;
      selectedKeys = new Set();
      currentQid = null;
      saveState();
      buildQueue(false, false);
      renderPractice();
      showToast(enabledNow ? "已开启题序随机乱序 + 选项打乱" : "已重新洗牌题序与选项");
    });

    $("#btn-submit-answer").addEventListener("click", submitCurrentAnswer);
    $("#btn-give-up-blank").addEventListener("click", () => submitBlankAnswer(true));
    $("#btn-mark-equivalent").addEventListener("click", overrideBlankAsCorrect);

    const mobileFilterBtn = $("#btn-mobile-filters");
    if (mobileFilterBtn) {
      mobileFilterBtn.addEventListener("click", () => {
        const bar = $("#practice-control-bar");
        if (!bar) return;
        const open = bar.classList.toggle("is-filters-open");
        mobileFilterBtn.setAttribute("aria-expanded", String(open));
        mobileFilterBtn.textContent = open ? "收起 ▴" : "筛选 ▾";
      });
    }
    const mobilePrevBtn = $("#btn-mobile-prev");
    if (mobilePrevBtn) mobilePrevBtn.addEventListener("click", goToPrevQuestion);
    const mobileGiveUpBtn = $("#btn-mobile-giveup");
    if (mobileGiveUpBtn) mobileGiveUpBtn.addEventListener("click", () => submitBlankAnswer(true));
    const mobileMarkEqBtn = $("#btn-mobile-mark-eq");
    if (mobileMarkEqBtn) mobileMarkEqBtn.addEventListener("click", overrideBlankAsCorrect);
    const mobileWbBtn = $("#btn-mobile-wb");
    if (mobileWbBtn) {
      mobileWbBtn.addEventListener("click", () => {
        const t = $("#btn-toggle-wrongbook");
        if (t) t.click();
      });
    }
    const mobileToggleDetailBtn = $("#btn-mobile-toggle-detail");
    if (mobileToggleDetailBtn) {
      mobileToggleDetailBtn.addEventListener("click", () => {
        mobileDetailOpen = !mobileDetailOpen;
        const card = $("#question-card");
        if (card) card.classList.toggle("is-mobile-detail-open", mobileDetailOpen);
        mobileToggleDetailBtn.textContent = mobileDetailOpen ? "收起 ▾" : "详情/笔记 ▴";
        if (mobileDetailOpen) {
          const fb = $("#feedback-panel");
          if (fb) fb.scrollIntoView({ behavior: "smooth", block: "start" });
        } else {
          resetMobileScrollTop();
        }
      });
    }
    const mobilePrimaryBtn = $("#btn-mobile-primary");
    if (mobilePrimaryBtn) {
      mobilePrimaryBtn.addEventListener("click", () => {
        if (reviewCursor !== null) {
          goForwardFromReview();
        } else if (submittedThisTurn) {
          advanceToNextQuestion();
        } else {
          submitCurrentAnswer();
        }
      });
    }
    $("#btn-next-question").addEventListener("click", () => {
      if (reviewCursor !== null) {
        goForwardFromReview();
      } else {
        advanceToNextQuestion();
      }
    });
    $("#btn-prev-question").addEventListener("click", goToPrevQuestion);
    $("#btn-prev-question-pre").addEventListener("click", goToPrevQuestion);
    $("#btn-review-back").addEventListener("click", exitReviewMode);
    $("#btn-review-return-bottom").addEventListener("click", exitReviewMode);
    $("#btn-review-redo").addEventListener("click", () => {
      const qid = getActivePracticeQid();
      if (qid) jumpToQuestion(qid);
    });

    $("#btn-toggle-wrongbook").addEventListener("click", () => {
      const targetQid = getActivePracticeQid();
      if (!targetQid) return;
      const rec = ensureRecord(targetQid);
      rec.inWrongBook = !rec.inWrongBook;
      if (rec.inWrongBook) {
        rec.everWrong = true;
        rec.correctStreak = 0;
      }
      saveState();
      updateHeaderAndBanner();
      if (reviewCursor !== null || lastTurnResult) {
        renderPractice();
      }
      showToast(rec.inWrongBook ? "已加入错题本" : "已标为掌握并移出错题本");
    });

    $("#q-note-input").addEventListener("input", (e) => {
      const targetQid = getActivePracticeQid();
      if (!targetQid) return;
      const rec = ensureRecord(targetQid);
      rec.note = e.target.value;
      saveState();
    });

    // 错题本交互
    $("#btn-wb-open-anki").addEventListener("click", () => {
      state.settings.ankiDeck = "activeWrong";
      ankiCramAhead = false;
      ankiCurrentQid = null;
      ankiRevealed = false;
      ankiGuessChoice = null;
      resetAnkiOptionCache();
      saveState();
      switchView("anki");
    });
    $("#btn-wb-practice-all").addEventListener("click", () => switchPracticeMode("wrong", "all", "all"));
    $("#btn-export-wb-md").addEventListener("click", exportWrongBookMarkdown);
    $("#wb-scope").addEventListener("change", renderWrongBook);
    $("#wb-session-filter").addEventListener("change", renderWrongBook);
    $("#wb-unit").addEventListener("change", renderWrongBook);
    $("#wb-type").addEventListener("change", renderWrongBook);
    $("#wb-sort").addEventListener("change", renderWrongBook);
    $("#wb-search").addEventListener("input", renderWrongBook);
    $("#wb-remove-policy").addEventListener("change", (e) => {
      state.settings.wrongRemovePolicy = e.target.value;
      saveState();
      showToast("错题移出规则已保存");
    });

    // 从之前几次记录 / 备份导入错题弹窗
    const wbImportModal = $("#wb-import-modal");
    $("#btn-wb-open-import").addEventListener("click", () => {
      modal.hidden = true;
      shortcutModal.hidden = true;
      searchModal.hidden = true;
      renderWbImportModal();
      wbImportModal.hidden = false;
    });
    $("#btn-close-wb-import").addEventListener("click", () => {
      wbImportModal.hidden = true;
    });
    wbImportModal.addEventListener("click", (e) => {
      if (e.target === wbImportModal) wbImportModal.hidden = true;
    });
    $("#btn-wb-imp-all").addEventListener("click", () => {
      document.querySelectorAll("[data-wb-imp-sess]").forEach((cb) => {
        if (!cb.disabled) cb.checked = true;
      });
      updateWbImportSummary();
    });
    $("#btn-wb-imp-recent2").addEventListener("click", () => {
      let count = 0;
      document.querySelectorAll("[data-wb-imp-sess]").forEach((cb) => {
        if (!cb.disabled && count < 2) {
          cb.checked = true;
          count += 1;
        } else {
          cb.checked = false;
        }
      });
      updateWbImportSummary();
    });
    $("#btn-wb-imp-none").addEventListener("click", () => {
      document.querySelectorAll("[data-wb-imp-sess]").forEach((cb) => {
        cb.checked = false;
      });
      updateWbImportSummary();
    });
    $("#btn-wb-imp-append").addEventListener("click", () => {
      const ids = Array.from(document.querySelectorAll("[data-wb-imp-sess]:checked")).map(
        (cb) => cb.dataset.wbImpSess
      );
      wbImportModal.hidden = true;
      importWrongFromSessions(ids, false);
    });
    $("#btn-wb-imp-replace").addEventListener("click", () => {
      const ids = Array.from(document.querySelectorAll("[data-wb-imp-sess]:checked")).map(
        (cb) => cb.dataset.wbImpSess
      );
      if (
        !window.confirm(
          "仅将待消灭错题本切换为所选这几次做错的题（不会删除任何历史刷题次数或统计），确定吗？"
        )
      ) {
        return;
      }
      wbImportModal.hidden = true;
      importWrongFromSessions(ids, true);
    });
    $("#input-wb-import-json").addEventListener("change", (e) => {
      importWrongFromJsonFiles(e.target.files);
      e.target.value = "";
    });

    // Anki 闪卡交互
    $("#anki-deck-select").addEventListener("change", (e) => {
      state.settings.ankiDeck = e.target.value;
      ankiCramAhead = false;
      ankiCurrentQid = null;
      ankiRevealed = false;
      ankiGuessChoice = null;
      ankiRandomSeedCache = [];
      resetAnkiOptionCache();
      saveState();
      updateHeaderAndBanner();
      renderAnki();
    });
    $("#anki-unit-filter").addEventListener("change", (e) => {
      state.settings.ankiUnitFilter = e.target.value;
      ankiCramAhead = false;
      ankiCurrentQid = null;
      ankiRevealed = false;
      ankiGuessChoice = null;
      ankiRandomSeedCache = [];
      resetAnkiOptionCache();
      saveState();
      updateHeaderAndBanner();
      renderAnki();
    });
    $("#anki-type-filter").addEventListener("change", (e) => {
      state.settings.ankiTypeFilter = e.target.value;
      ankiCramAhead = false;
      ankiCurrentQid = null;
      ankiRevealed = false;
      ankiGuessChoice = null;
      ankiRandomSeedCache = [];
      resetAnkiOptionCache();
      saveState();
      updateHeaderAndBanner();
      renderAnki();
    });
    $("#anki-order").addEventListener("change", (e) => {
      state.settings.ankiOrder = e.target.value;
      ankiCurrentQid = null;
      ankiRevealed = false;
      ankiGuessChoice = null;
      ankiRandomSeedCache = [];
      resetAnkiOptionCache();
      saveState();
      renderAnki();
    });
    $("#anki-shuffle-options").addEventListener("change", (e) => {
      state.settings.shuffleOptions = e.target.checked;
      if (!ankiRevealed) {
        resetAnkiOptionCache();
      }
      saveState();
      renderAnki();
      showToast(state.settings.shuffleOptions ? "已开启选项打乱" : "已恢复原卷选项顺序");
    });
    $("#btn-anki-reshuffle").addEventListener("click", () => {
      const enabledNow = state.settings.ankiOrder !== "random" && !state.settings.shuffleOptions;
      if (enabledNow) {
        state.settings.ankiOrder = "random";
        state.settings.shuffleOptions = true;
      }
      ankiRandomSeedCache = [];
      ankiCurrentQid = null;
      ankiRevealed = false;
      ankiGuessChoice = null;
      resetAnkiOptionCache();
      saveState();
      renderAnki();
      showToast(enabledNow ? "已开启卡片乱序 + 选项打乱" : "已重新洗牌卡片与选项");
    });
    $("#anki-show-options").addEventListener("change", (e) => {
      state.settings.ankiShowOptions = e.target.checked;
      saveState();
      renderAnki();
    });
    $("#anki-auto-master").addEventListener("change", (e) => {
      state.settings.ankiAutoMasterEasy = e.target.checked;
      saveState();
    });
    $("#btn-anki-reveal").addEventListener("click", () => {
      if (!ankiCurrentQid) return;
      ankiRevealed = true;
      renderAnki();
    });
    $$("[data-anki-rate]").forEach((btn) => {
      btn.addEventListener("click", () => rateCurrentAnkiCard(btn.dataset.ankiRate));
    });
    $("#btn-anki-undo").addEventListener("click", undoLastAnkiRating);
    $("#anki-note-input").addEventListener("input", (e) => {
      if (!ankiCurrentQid) return;
      const r = ensureRecord(ankiCurrentQid);
      r.note = e.target.value;
      saveState();
    });
    $("#btn-anki-toggle-wb").addEventListener("click", () => {
      if (!ankiCurrentQid) return;
      const r = ensureRecord(ankiCurrentQid);
      r.inWrongBook = !r.inWrongBook;
      if (r.inWrongBook) {
        r.everWrong = true;
        r.correctStreak = 0;
      }
      saveState();
      updateHeaderAndBanner();
      renderAnki();
      showToast(r.inWrongBook ? "已加入/保留在错题本" : "已标为掌握并移出错题本");
    });
    $("#btn-anki-reset-card").addEventListener("click", () => {
      if (!ankiCurrentQid) return;
      if (state.srs && state.srs[ankiCurrentQid]) {
        delete state.srs[ankiCurrentQid];
      }
      ankiRevealed = false;
      ankiGuessChoice = null;
      resetAnkiOptionCache();
      saveState();
      updateHeaderAndBanner();
      renderAnki();
      showToast("已重置本卡记忆曲线");
    });
    $("#btn-anki-jump-quiz").addEventListener("click", () => {
      if (ankiCurrentQid) jumpToQuestion(ankiCurrentQid);
    });

    // 题库总览交互
    $("#bank-status").addEventListener("change", renderBank);
    $("#bank-unit").addEventListener("change", renderBank);
    $("#bank-type").addEventListener("change", renderBank);
    $("#bank-search").addEventListener("input", renderBank);
    $("#bank-show-answers").addEventListener("change", renderBank);
    $("#btn-new-session").addEventListener("click", startNewSessionManually);

    // 弹窗
    const modal = $("#data-modal");
    const shortcutModal = $("#shortcut-modal");
    const searchModal = $("#search-modal");

    function openSearchModal() {
      modal.hidden = true;
      shortcutModal.hidden = true;
      wbImportModal.hidden = true;
      searchModal.hidden = false;
      renderGlobalSearch();
      const input = $("#global-search-input");
      setTimeout(() => {
        input.focus();
        input.select();
      }, 0);
    }

    $("#btn-open-search-modal").addEventListener("click", openSearchModal);
    $("#btn-close-search-modal").addEventListener("click", () => {
      searchModal.hidden = true;
    });
    searchModal.addEventListener("click", (e) => {
      if (e.target === searchModal) searchModal.hidden = true;
    });
    $("#global-search-input").addEventListener("input", renderGlobalSearch);
    $("#global-search-type").addEventListener("change", renderGlobalSearch);
    $("#global-search-show-ans").addEventListener("change", renderGlobalSearch);
    $("#btn-clear-global-search").addEventListener("click", () => {
      const inp = $("#global-search-input");
      inp.value = "";
      renderGlobalSearch();
      inp.focus();
    });

    $("#btn-open-data-modal").addEventListener("click", () => {
      shortcutModal.hidden = true;
      searchModal.hidden = true;
      wbImportModal.hidden = true;
      $("#setting-auto-submit").checked = Boolean(state.settings.autoSubmitSingle);
      $("#setting-shuffle-options").checked = Boolean(state.settings.shuffleOptions);
      modal.hidden = false;
    });
    $("#btn-close-modal").addEventListener("click", () => {
      modal.hidden = true;
    });
    modal.addEventListener("click", (e) => {
      if (e.target === modal) modal.hidden = true;
    });

    $("#btn-open-shortcut-modal").addEventListener("click", () => {
      modal.hidden = true;
      searchModal.hidden = true;
      wbImportModal.hidden = true;
      shortcutModal.hidden = !shortcutModal.hidden;
    });
    $("#btn-close-shortcut-modal").addEventListener("click", () => {
      shortcutModal.hidden = true;
    });
    shortcutModal.addEventListener("click", (e) => {
      if (e.target === shortcutModal) shortcutModal.hidden = true;
    });

    $("#setting-auto-submit").addEventListener("change", (e) => {
      state.settings.autoSubmitSingle = e.target.checked;
      saveState();
      renderPractice();
    });

    $("#setting-shuffle-options").addEventListener("change", (e) => {
      state.settings.shuffleOptions = e.target.checked;
      if (!submittedThisTurn) {
        resetPracticeOptionCache();
      }
      if (!ankiRevealed) {
        resetAnkiOptionCache();
      }
      saveState();
      if (activeView === "practice") {
        renderPractice();
      } else if (activeView === "anki") {
        renderAnki();
      } else {
        renderPracticeControls();
      }
    });

    $("#btn-export-json").addEventListener("click", exportProgressJson);

    $("#input-import-json").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || ""));
          if (!parsed || typeof parsed.records !== "object") {
            throw new Error("格式无效");
          }
          const base = cloneDefaultState();
          const importedState = {
            ...base,
            ...parsed,
            settings: { ...base.settings, ...(parsed.settings || {}) },
            records: parsed.records || {},
            recentLog: Array.isArray(parsed.recentLog) ? parsed.recentLog : [],
            sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
            activeSessionId: parsed.activeSessionId || null,
            srs: parsed.srs && typeof parsed.srs === "object" ? parsed.srs : {},
            ankiStats:
              parsed.ankiStats && typeof parsed.ankiStats === "object"
                ? { ...base.ankiStats, ...parsed.ankiStats }
                : { ...base.ankiStats },
          };
          const jsonMigrated = migrateDuplicateRecords(importedState);
          backfillInitialSessionIfNeeded(importedState);
          state = importedState;
          ankiCurrentQid = null;
          ankiRevealed = false;
          ankiGuessChoice = null;
          ankiUndoStack = [];
          ankiRandomSeedCache = [];
          randomSeedCache = [];
          resetPracticeOptionCache();
          resetAnkiOptionCache();
          saveState();
          applyTheme();
          updateHeaderAndBanner();
          reviewCursor = null;
          singlePracticeMode = false;
          currentQid = null;
          buildQueue(false);
          switchView(activeView);
          modal.hidden = true;
          showToast(
            jsonMigrated > 0
              ? `已导入备份并自动合并 ${jsonMigrated} 条重复题记录`
              : "已成功导入进度备份"
          );
        } catch (err) {
          showToast("导入失败：" + (err?.message || "JSON 格式错误"));
        } finally {
          e.target.value = "";
        }
      };
      reader.readAsText(file, "utf-8");
    });

    $("#btn-reset-all").addEventListener("click", () => {
      if (!window.confirm("确定清空全部刷题记忆、错题本和个人笔记吗？此操作不可撤销。")) return;
      const keepTheme = state.settings.theme;
      state = cloneDefaultState();
      state.settings.theme = keepTheme;
      loadFailed = false;
      saveState();
      updateHeaderAndBanner();
      reviewCursor = null;
      singlePracticeMode = false;
      currentQid = null;
      submittedThisTurn = false;
      lastTurnResult = null;
      selectedKeys = new Set();
      blankInputValues = [];
      ankiCurrentQid = null;
      ankiRevealed = false;
      ankiGuessChoice = null;
      ankiCramAhead = false;
      ankiUndoStack = [];
      ankiRandomSeedCache = [];
      randomSeedCache = [];
      resetPracticeOptionCache();
      resetAnkiOptionCache();
      buildQueue(false);
      switchView("practice");
      modal.hidden = true;
      showToast("已清空全部刷题记忆");
    });

    // 快捷键（兼容中文输入法、小键盘，放行系统组合键）
    const CODE_TO_LETTER = {
      KeyA: "A",
      KeyB: "B",
      KeyC: "C",
      KeyD: "D",
      KeyE: "E",
      KeyF: "F",
      Digit1: "A",
      Digit2: "B",
      Digit3: "C",
      Digit4: "D",
      Digit5: "E",
      Digit6: "F",
      Numpad1: "A",
      Numpad2: "B",
      Numpad3: "C",
      Numpad4: "D",
      Numpad5: "E",
      Numpad6: "F",
    };

    document.addEventListener("keydown", (e) => {
      if (e.repeat) return;

      const lockScreenEl = $("#lock-screen");
      if (lockScreenEl && !lockScreenEl.hidden) {
        if (/^[0-9]$/.test(e.key)) {
          e.preventDefault();
          handlePinDigit(e.key);
        } else if (e.key === "Backspace") {
          e.preventDefault();
          handlePinBackspace();
        } else if (e.key === "Escape") {
          e.preventDefault();
          handlePinClear();
        }
        return;
      }

      const activeTag = document.activeElement?.tagName;
      const inEditable = activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT";

      if ((e.metaKey || e.ctrlKey) && e.code === "KeyK") {
        e.preventDefault();
        if (searchModal.hidden) {
          openSearchModal();
        } else {
          searchModal.hidden = true;
        }
        return;
      }

      if (e.key === "Escape") {
        if (inEditable && searchModal.hidden) {
          e.preventDefault();
          document.activeElement.blur();
          return;
        }
        if (!searchModal.hidden || !shortcutModal.hidden || !modal.hidden || !wbImportModal.hidden) {
          e.preventDefault();
          searchModal.hidden = true;
          shortcutModal.hidden = true;
          modal.hidden = true;
          wbImportModal.hidden = true;
        }
        return;
      }

      if (inEditable) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.code === "Slash" && !e.shiftKey) {
        e.preventDefault();
        openSearchModal();
        return;
      }

      if (e.key === "?" || (e.code === "Slash" && e.shiftKey)) {
        e.preventDefault();
        modal.hidden = true;
        searchModal.hidden = true;
        wbImportModal.hidden = true;
        shortcutModal.hidden = !shortcutModal.hidden;
        return;
      }

      if (!searchModal.hidden || !shortcutModal.hidden || !modal.hidden || !wbImportModal.hidden) return;

      if (e.code === "KeyT") {
        e.preventDefault();
        state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
        applyTheme();
        saveState();
        showToast(state.settings.theme === "dark" ? "已切换深色主题" : "已切换浅色主题");
        return;
      }

      if (activeView === "anki") {
        if (e.code === "KeyZ") {
          e.preventDefault();
          undoLastAnkiRating();
          return;
        }
        if (e.code === "KeyO") {
          e.preventDefault();
          state.settings.ankiShowOptions = state.settings.ankiShowOptions === false;
          saveState();
          renderAnki();
          showToast(state.settings.ankiShowOptions ? "已开启正面显示选项" : "已切换为纯盲背模式");
          return;
        }
        if (!ankiCurrentQid) return;
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          if (!ankiRevealed) {
            ankiRevealed = true;
            renderAnki();
          } else {
            rateCurrentAnkiCard("good");
          }
          return;
        }
        if (ankiRevealed) {
          const ankiRateMap = {
            Digit1: "again",
            Numpad1: "again",
            Digit2: "hard",
            Numpad2: "hard",
            Digit3: "good",
            Numpad3: "good",
            Digit4: "easy",
            Numpad4: "easy",
          };
          const rateKey = ankiRateMap[e.code];
          if (rateKey) {
            e.preventDefault();
            rateCurrentAnkiCard(rateKey);
            return;
          }
          if (e.code === "KeyM") {
            e.preventDefault();
            $("#btn-anki-toggle-wb").click();
            return;
          }
          if (e.code === "KeyN") {
            e.preventDefault();
            const noteEl = $("#anki-note-input");
            noteEl.focus();
            const len = noteEl.value.length;
            noteEl.setSelectionRange(len, len);
          }
        }
        return;
      }

      if (activeView !== "practice") return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        goToPrevQuestion();
        return;
      }

      const isReviewing = reviewCursor !== null && Boolean(state.recentLog[reviewCursor]);
      if (isReviewing) {
        if (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          goForwardFromReview();
          return;
        }
        if (e.code === "KeyM") {
          e.preventDefault();
          $("#btn-toggle-wrongbook").click();
          return;
        }
        if (e.code === "KeyN") {
          e.preventDefault();
          const noteEl = $("#q-note-input");
          noteEl.focus();
          const len = noteEl.value.length;
          noteEl.setSelectionRange(len, len);
        }
        return;
      }

      if (!currentQid) return;
      const q = QUESTION_MAP.get(currentQid);
      if (!q) return;

      const mappedLetter = CODE_TO_LETTER[e.code] || null;
      if (mappedLetter && !submittedThisTurn && q.type !== "blank") {
        const displayOpts = getPracticeDisplayOptions(q, false);
        const matched = displayOpts.find((o) => o.displayKey === mappedLetter);
        if (matched) {
          e.preventDefault();
          handleOptionClick(matched.origKey);
        }
        return;
      }

      if (e.key === "ArrowRight") {
        if (submittedThisTurn) {
          e.preventDefault();
          advanceToNextQuestion();
        }
        return;
      }

      if (e.code === "KeyM") {
        if (submittedThisTurn) {
          e.preventDefault();
          $("#btn-toggle-wrongbook").click();
        }
        return;
      }

      if (e.code === "KeyN") {
        if (submittedThisTurn) {
          e.preventDefault();
          const noteEl = $("#q-note-input");
          noteEl.focus();
          const len = noteEl.value.length;
          noteEl.setSelectionRange(len, len);
        }
        return;
      }

      if (e.key === "Enter" || e.key === " ") {
        if (submittedThisTurn) {
          e.preventDefault();
          advanceToNextQuestion();
        } else if (
          q.type !== "blank" &&
          selectedKeys.size > 0 &&
          (q.type === "multi" || !state.settings.autoSubmitSingle)
        ) {
          e.preventDefault();
          submitCurrentAnswer();
        }
      }
    });
  }

  // ========== 数字键盘密码锁与 GitHub 私有仓库云端同步 ==========
  const PIN_SALT = "labor-edu-quiz-pin-v1:";
  const PIN_HASH = "8ce20e92cfe5fa3e128469013bd8bccf1278167395556b1675b17f40e839487e";
  const PIN_LEN = 6;
  const UNLOCK_KEY = "labor_edu_unlock_v1";
  const SYNC_CFG_KEY = "labor_edu_sync_cfg_v1";
  const DEFAULT_SYNC_CFG = {
    owner: "KumaBro",
    repo: "labor-edu-quiz-memory",
    branch: "main",
    path: "progress.json",
    token: "",
    autoSync: true,
    lastSyncAt: 0,
    lastSha: "",
  };

  let pinBuffer = "";
  let pinBusy = false;
  let syncCfg = loadSyncCfg();
  let syncStateLabel = "idle"; // 'idle' | 'syncing' | 'synced' | 'error'
  let syncPushTimer = null;
  let syncDirty = false;
  let syncInFlight = false;
  let appInitialized = false;

  function sha256FallbackHex(str) {
    const bytes = new TextEncoder().encode(str);
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const data = new Uint8Array(paddedLen);
    data.set(bytes);
    data[bytes.length] = 0x80;
    const dv = new DataView(data.buffer);
    dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    const w = new Uint32Array(64);

    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, "0")).join("");
  }

  async function sha256Hex(text) {
    try {
      if (window.crypto && window.crypto.subtle) {
        const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
        return Array.from(new Uint8Array(buf))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
      }
    } catch {
      // Fall back to pure JS SHA-256 when subtle crypto is unavailable (e.g. file://)
    }
    return sha256FallbackHex(text);
  }

  function isSessionUnlocked() {
    try {
      const raw = localStorage.getItem(UNLOCK_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Boolean(parsed && parsed.unlocked === true && parsed.hash === PIN_HASH);
    } catch {
      return false;
    }
  }

  function renderPinDots(isError = false) {
    const dotsWrap = $("#pin-dots");
    if (!dotsWrap) return;
    dotsWrap.classList.toggle("is-error", isError);
    dotsWrap.querySelectorAll(".pin-dot").forEach((dot, idx) => {
      dot.classList.toggle("is-filled", idx < pinBuffer.length);
    });
  }

  function showLockScreen() {
    pinBuffer = "";
    pinBusy = false;
    const lockEl = $("#lock-screen");
    const appEl = $("#app-shell");
    if (lockEl) lockEl.hidden = false;
    if (appEl) appEl.hidden = true;
    const errEl = $("#pin-error");
    if (errEl) errEl.textContent = "";
    renderPinDots(false);
  }

  function unlockAppUI() {
    const lockEl = $("#lock-screen");
    const appEl = $("#app-shell");
    if (lockEl) lockEl.hidden = true;
    if (appEl) appEl.hidden = false;
    if (syncCfg.token && syncCfg.autoSync) {
      pullAndMergeFromCloud(true);
    }
  }

  async function verifyPinIfComplete() {
    if (pinBuffer.length < PIN_LEN || pinBusy) return;
    pinBusy = true;
    const digest = await sha256Hex(PIN_SALT + pinBuffer);
    if (digest === PIN_HASH) {
      try {
        localStorage.setItem(UNLOCK_KEY, JSON.stringify({ unlocked: true, hash: PIN_HASH }));
      } catch {
        // ignore storage quota errors
      }
      pinBuffer = "";
      pinBusy = false;
      renderPinDots(false);
      const errEl = $("#pin-error");
      if (errEl) errEl.textContent = "";
      unlockAppUI();
      showToast("已解锁");
      return;
    }

    const errEl = $("#pin-error");
    if (errEl) errEl.textContent = "密码错误，请重新输入";
    const dotsWrap = $("#pin-dots");
    renderPinDots(true);
    if (dotsWrap) {
      dotsWrap.classList.remove("is-shake");
      void dotsWrap.offsetWidth;
      dotsWrap.classList.add("is-shake");
    }
    setTimeout(() => {
      pinBuffer = "";
      pinBusy = false;
      renderPinDots(false);
    }, 360);
  }

  function handlePinDigit(digit) {
    if (pinBusy || pinBuffer.length >= PIN_LEN) return;
    const errEl = $("#pin-error");
    if (errEl) errEl.textContent = "";
    pinBuffer += digit;
    renderPinDots(false);
    if (pinBuffer.length === PIN_LEN) {
      verifyPinIfComplete();
    }
  }

  function handlePinBackspace() {
    if (pinBusy || pinBuffer.length === 0) return;
    pinBuffer = pinBuffer.slice(0, -1);
    renderPinDots(false);
  }

  function handlePinClear() {
    if (pinBusy) return;
    pinBuffer = "";
    const errEl = $("#pin-error");
    if (errEl) errEl.textContent = "";
    renderPinDots(false);
  }

  function loadSyncCfg() {
    try {
      const raw = localStorage.getItem(SYNC_CFG_KEY);
      if (!raw) return { ...DEFAULT_SYNC_CFG };
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_SYNC_CFG,
        ...(parsed && typeof parsed === "object" ? parsed : {}),
      };
    } catch {
      return { ...DEFAULT_SYNC_CFG };
    }
  }

  function saveSyncCfg() {
    try {
      localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(syncCfg));
    } catch {
      // ignore storage errors
    }
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToUtf8(b64) {
    const clean = String(b64 || "").replace(/\s+/g, "");
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function updateSyncStatusUI(status, message) {
    syncStateLabel = status;
    const btn = $("#btn-sync-status");
    const lbl = $("#sync-status-label");
    const badge = $("#sync-modal-badge");
    const txt = $("#sync-modal-status");
    const hasToken = Boolean(syncCfg.token);

    if (btn && lbl) {
      btn.classList.remove("is-synced", "is-syncing", "is-error");
      if (!hasToken) {
        lbl.textContent = "本地记忆";
      } else if (status === "syncing") {
        btn.classList.add("is-syncing");
        lbl.textContent = "同步中…";
      } else if (status === "error") {
        btn.classList.add("is-error");
        lbl.textContent = "同步失败";
      } else if (syncCfg.lastSyncAt > 0) {
        btn.classList.add("is-synced");
        lbl.textContent = "云端已同步";
      } else {
        lbl.textContent = "待同步";
      }
    }

    const mobileDot = $("#mobile-sync-dot");
    if (mobileDot) {
      mobileDot.classList.remove("is-synced", "is-syncing", "is-error");
      if (hasToken) {
        if (status === "syncing") mobileDot.classList.add("is-syncing");
        else if (status === "error") mobileDot.classList.add("is-error");
        else if (syncCfg.lastSyncAt > 0) mobileDot.classList.add("is-synced");
      }
    }

    if (badge) {
      badge.classList.remove("is-synced", "is-syncing", "is-error");
      if (!hasToken) {
        badge.textContent = "未配置";
      } else if (status === "syncing") {
        badge.classList.add("is-syncing");
        badge.textContent = "同步中…";
      } else if (status === "error") {
        badge.classList.add("is-error");
        badge.textContent = "同步失败";
      } else if (syncCfg.lastSyncAt > 0) {
        badge.classList.add("is-synced");
        badge.textContent = "已同步";
      } else {
        badge.textContent = "已配置";
      }
    }

    if (txt) {
      if (message) {
        txt.textContent = message;
      } else if (!hasToken) {
        txt.textContent = "当前使用浏览器本地记忆（配置 Token 后可跨设备云端同步）。";
      } else if (syncCfg.lastSyncAt > 0) {
        txt.textContent = `上次同步时间：${formatTime(syncCfg.lastSyncAt)} · 目标 ${syncCfg.owner}/${syncCfg.repo}/${syncCfg.path}`;
      } else {
        txt.textContent = `已配置目标 ${syncCfg.owner}/${syncCfg.repo}/${syncCfg.path}，等待首次同步。`;
      }
    }
  }

  function populateSyncModalFields() {
    const repoEl = $("#sync-repo-input");
    const pathEl = $("#sync-path-input");
    const tokEl = $("#sync-token-input");
    const autoEl = $("#sync-auto-toggle");
    if (repoEl) repoEl.value = `${syncCfg.owner}/${syncCfg.repo}`;
    if (pathEl) pathEl.value = syncCfg.path || "progress.json";
    if (tokEl) tokEl.value = syncCfg.token || "";
    if (autoEl) autoEl.checked = syncCfg.autoSync !== false;
    updateSyncStatusUI(syncStateLabel);
  }

  function parseRepoInput(raw) {
    const cleaned = String(raw || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
    const parts = cleaned.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    return { owner: parts[0].trim(), repo: parts[1].trim() };
  }

  function mergeQuizStates(localSt, remoteSt) {
    const base = cloneDefaultState();
    const l = localSt && typeof localSt === "object" ? localSt : base;
    const r = remoteSt && typeof remoteSt === "object" ? remoteSt : base;
    const lUpdated = Number(l.updatedAt || 0);
    const rUpdated = Number(r.updatedAt || 0);

    const mergedRecords = {};
    const allQids = new Set([...Object.keys(l.records || {}), ...Object.keys(r.records || {})]);
    for (const qid of allQids) {
      const lr = l.records?.[qid];
      const rr = r.records?.[qid];
      if (!lr && rr) {
        mergedRecords[qid] = JSON.parse(JSON.stringify(rr));
        continue;
      }
      if (lr && !rr) {
        mergedRecords[qid] = JSON.parse(JSON.stringify(lr));
        continue;
      }
      const histMap = new Map();
      for (const h of [...(lr.history || []), ...(rr.history || [])]) {
        if (!h) continue;
        const key = `${h.at || 0}|${h.chosen || ""}|${h.correct ? 1 : 0}`;
        if (!histMap.has(key)) histMap.set(key, { ...h });
      }
      const rec = createEmptyRecord();
      rec.history = Array.from(histMap.values());
      rec.everWrong = Boolean(lr.everWrong || rr.everWrong);

      const lLast = Number(lr.lastAnsweredAt || 0);
      const rLast = Number(rr.lastAnsweredAt || 0);
      if (lLast > rLast) {
        rec.inWrongBook = Boolean(lr.inWrongBook);
      } else if (rLast > lLast) {
        rec.inWrongBook = Boolean(rr.inWrongBook);
      } else {
        rec.inWrongBook = lUpdated >= rUpdated ? Boolean(lr.inWrongBook) : Boolean(rr.inWrongBook);
      }

      const ln = String(lr.note || "").trim();
      const rn = String(rr.note || "").trim();
      if (ln && rn && ln !== rn) {
        rec.note = lUpdated >= rUpdated ? ln : rn;
      } else {
        rec.note = ln || rn;
      }
      recomputeRecordFromHistory(rec);
      mergedRecords[qid] = rec;
    }

    const logMap = new Map();
    for (const it of [...(l.recentLog || []), ...(r.recentLog || [])]) {
      if (!it) continue;
      const key = `${it.at || 0}|${it.qid || ""}|${it.chosen || ""}`;
      if (!logMap.has(key)) logMap.set(key, { ...it });
    }
    const mergedLog = Array.from(logMap.values())
      .sort((a, b) => (b.at || 0) - (a.at || 0))
      .slice(0, 300);

    const sessMap = new Map();
    for (const s of [...(l.sessions || []), ...(r.sessions || [])]) {
      if (!s || !s.id) continue;
      if (!sessMap.has(s.id)) {
        sessMap.set(s.id, { ...s, entries: Array.isArray(s.entries) ? s.entries.slice() : [] });
      } else {
        const cur = sessMap.get(s.id);
        const eMap = new Map();
        for (const e of [...(cur.entries || []), ...(s.entries || [])]) {
          if (!e) continue;
          const ek = `${e.at || 0}|${e.qid || ""}|${e.chosen || ""}`;
          if (!eMap.has(ek)) eMap.set(ek, { ...e });
        }
        cur.entries = Array.from(eMap.values()).sort((a, b) => (a.at || 0) - (b.at || 0));
        cur.startedAt = Math.min(cur.startedAt || Infinity, s.startedAt || Infinity);
        if (!Number.isFinite(cur.startedAt)) cur.startedAt = 0;
        cur.endedAt = Math.max(cur.endedAt || 0, s.endedAt || 0);
        cur.closed = Boolean(cur.closed && s.closed);
      }
    }
    const mergedSessions = Array.from(sessMap.values()).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));

    const mergedSrs = {};
    const allSrsKeys = new Set([...Object.keys(l.srs || {}), ...Object.keys(r.srs || {})]);
    for (const qid of allSrsKeys) {
      const lc = l.srs?.[qid];
      const rc = r.srs?.[qid];
      if (!lc && rc) {
        mergedSrs[qid] = { ...rc };
      } else if (lc && !rc) {
        mergedSrs[qid] = { ...lc };
      } else {
        const lRev = Number(lc.totalReviews || 0);
        const rRev = Number(rc.totalReviews || 0);
        if (lRev > rRev) mergedSrs[qid] = { ...lc };
        else if (rRev > lRev) mergedSrs[qid] = { ...rc };
        else mergedSrs[qid] = Number(lc.lastReviewAt || 0) >= Number(rc.lastReviewAt || 0) ? { ...lc } : { ...rc };
      }
    }

    const la = l.ankiStats || base.ankiStats;
    const ra = r.ankiStats || base.ankiStats;
    const today = getTodayKey();
    let todayCount = 0;
    if (la.todayDate === today) todayCount = Math.max(todayCount, Number(la.todayCount || 0));
    if (ra.todayDate === today) todayCount = Math.max(todayCount, Number(ra.todayCount || 0));

    const merged = {
      ...base,
      updatedAt: Math.max(lUpdated, rUpdated, Date.now()),
      settings: {
        ...base.settings,
        ...(rUpdated > lUpdated ? r.settings || {} : l.settings || {}),
      },
      records: mergedRecords,
      recentLog: mergedLog,
      sessions: mergedSessions,
      activeSessionId: rUpdated > lUpdated ? r.activeSessionId || null : l.activeSessionId || null,
      srs: mergedSrs,
      ankiStats: {
        todayDate: today,
        todayCount,
        totalReviews: Math.max(Number(la.totalReviews || 0), Number(ra.totalReviews || 0)),
      },
    };
    migrateDuplicateRecords(merged);
    return merged;
  }

  function hasNewDataCompared(merged, other) {
    const o = other && typeof other === "object" ? other : {};
    if (Object.keys(merged.records || {}).length !== Object.keys(o.records || {}).length) return true;
    for (const [qid, rec] of Object.entries(merged.records || {})) {
      const or = o.records?.[qid];
      if (!or) return true;
      if ((rec.attempts || 0) !== (or.attempts || 0)) return true;
      if (Boolean(rec.inWrongBook) !== Boolean(or.inWrongBook)) return true;
      if (String(rec.note || "") !== String(or.note || "")) return true;
    }
    if (Object.keys(merged.srs || {}).length !== Object.keys(o.srs || {}).length) return true;
    if ((merged.ankiStats?.totalReviews || 0) !== (o.ankiStats?.totalReviews || 0)) return true;
    if ((merged.sessions?.length || 0) !== (o.sessions?.length || 0)) return true;
    return false;
  }

  function buildContentsUrl() {
    const encodedPath = String(syncCfg.path || "progress.json")
      .split("/")
      .map(encodeURIComponent)
      .join("/");
    return `https://api.github.com/repos/${encodeURIComponent(syncCfg.owner)}/${encodeURIComponent(
      syncCfg.repo
    )}/contents/${encodedPath}`;
  }

  function ghHeaders() {
    return {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${syncCfg.token}`,
      "Content-Type": "application/json",
    };
  }

  async function fetchRemoteProgress() {
    const url = `${buildContentsUrl()}?ref=${encodeURIComponent(syncCfg.branch || "main")}&_t=${Date.now()}`;
    const res = await fetch(url, { headers: ghHeaders(), cache: "no-store" });
    if (res.status === 404) {
      return { exists: false, sha: "", data: null };
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}${errText ? ": " + errText.slice(0, 120) : ""}`);
    }
    const json = await res.json();
    const rawText = base64ToUtf8(json.content || "");
    const parsed = rawText.trim() ? JSON.parse(rawText) : null;
    return { exists: true, sha: json.sha || "", data: parsed };
  }

  async function putRemoteProgress(dataObj, sha) {
    const payload = {
      version: 1,
      updatedAt: dataObj.updatedAt || Date.now(),
      settings: dataObj.settings || {},
      records: dataObj.records || {},
      recentLog: dataObj.recentLog || [],
      sessions: dataObj.sessions || [],
      activeSessionId: dataObj.activeSessionId || null,
      srs: dataObj.srs || {},
      ankiStats: dataObj.ankiStats || { todayDate: "", todayCount: 0, totalReviews: 0 },
    };
    const body = {
      message: `Sync quiz progress (${new Date().toISOString().slice(0, 19).replace("T", " ")})`,
      branch: syncCfg.branch || "main",
      content: utf8ToBase64(JSON.stringify(payload, null, 2) + "\n"),
    };
    if (sha) body.sha = sha;

    const res = await fetch(buildContentsUrl(), {
      method: "PUT",
      headers: ghHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const out = await res.json();
    return out?.content?.sha || "";
  }

  function applyMergedStateToUI(merged) {
    state = merged;
    saveState(true);
    applyTheme();
    populateDynamicBankLabels();
    updateHeaderAndBanner();
    buildQueue(true);
    if (activeView === "practice") renderPractice();
    else if (activeView === "wrongbook") renderWrongBook();
    else if (activeView === "anki") renderAnki();
    else if (activeView === "stats") renderStats();
    else if (activeView === "bank") renderBank();
  }

  async function pullAndMergeFromCloud(quiet = false) {
    if (!syncCfg.token || syncInFlight) return false;
    syncInFlight = true;
    updateSyncStatusUI("syncing", "正在从私有仓库拉取并合并进度…");
    try {
      const remote = await fetchRemoteProgress();
      syncCfg.lastSha = remote.sha || "";
      if (remote.exists && remote.data && typeof remote.data === "object") {
        const merged = mergeQuizStates(state, remote.data);
        const needApplyLocal = hasNewDataCompared(merged, state);
        const needPushRemote = hasNewDataCompared(merged, remote.data);
        if (needApplyLocal) {
          applyMergedStateToUI(merged);
        }
        if (needPushRemote) {
          const newSha = await putRemoteProgress(merged, remote.sha);
          syncCfg.lastSha = newSha;
        }
      } else {
        const newSha = await putRemoteProgress(state, "");
        syncCfg.lastSha = newSha;
      }
      syncCfg.lastSyncAt = Date.now();
      syncDirty = false;
      saveSyncCfg();
      updateSyncStatusUI("synced");
      if (!quiet) showToast("已与 GitHub 私有仓库完成双向合并同步");
      return true;
    } catch (err) {
      console.error("[cloud pull failed]", err);
      updateSyncStatusUI("error", `同步失败：${err?.message || "网络或 Token 权限错误"}`);
      if (!quiet) showToast("云端同步失败：" + (err?.message || "请检查 Token 权限"));
      return false;
    } finally {
      syncInFlight = false;
    }
  }

  async function pushToCloud(quiet = true, retried = false) {
    if (!syncCfg.token || syncInFlight) return false;
    syncInFlight = true;
    updateSyncStatusUI("syncing", "正在同步刷题记录到私有仓库…");
    try {
      let sha = syncCfg.lastSha || "";
      if (!sha) {
        const remote = await fetchRemoteProgress();
        sha = remote.sha || "";
        if (remote.exists && remote.data && hasNewDataCompared(remote.data, state)) {
          const merged = mergeQuizStates(state, remote.data);
          applyMergedStateToUI(merged);
        }
      }
      const newSha = await putRemoteProgress(state, sha);
      syncCfg.lastSha = newSha;
      syncCfg.lastSyncAt = Date.now();
      syncDirty = false;
      saveSyncCfg();
      updateSyncStatusUI("synced");
      if (!quiet) showToast("已同步到 GitHub 私有仓库");
      return true;
    } catch (err) {
      if (err && err.status === 409 && !retried) {
        syncInFlight = false;
        try {
          const remote = await fetchRemoteProgress();
          const merged = remote.data ? mergeQuizStates(state, remote.data) : state;
          applyMergedStateToUI(merged);
          syncCfg.lastSha = remote.sha || "";
          return await pushToCloud(quiet, true);
        } catch (retryErr) {
          console.error("[cloud conflict retry failed]", retryErr);
          updateSyncStatusUI("error", `冲突重试失败：${retryErr?.message || "未知错误"}`);
          return false;
        }
      }
      console.error("[cloud push failed]", err);
      updateSyncStatusUI("error", `同步失败：${err?.message || "网络或 Token 权限错误"}`);
      if (!quiet) showToast("云端同步失败：" + (err?.message || "请检查 Token 权限"));
      return false;
    } finally {
      syncInFlight = false;
    }
  }

  function scheduleCloudPush() {
    if (!appInitialized || !syncCfg.token || syncCfg.autoSync === false) return;
    syncDirty = true;
    if (syncPushTimer) clearTimeout(syncPushTimer);
    syncPushTimer = setTimeout(() => {
      syncPushTimer = null;
      if (syncDirty) pushToCloud(true);
    }, 2500);
  }

  function bindLockAndSyncEvents() {
    document.querySelectorAll("[data-pin-digit]").forEach((btn) => {
      btn.addEventListener("click", () => handlePinDigit(btn.dataset.pinDigit));
    });
    const clearBtn = document.querySelector('[data-pin-action="clear"]');
    if (clearBtn) clearBtn.addEventListener("click", handlePinClear);
    const backBtn = document.querySelector('[data-pin-action="backspace"]');
    if (backBtn) backBtn.addEventListener("click", handlePinBackspace);

    const lockBtn = $("#btn-lock-app");
    if (lockBtn) {
      lockBtn.addEventListener("click", () => {
        try {
          localStorage.removeItem(UNLOCK_KEY);
        } catch {
          // ignore
        }
        showLockScreen();
      });
    }

    const syncStatusBtn = $("#btn-sync-status");
    if (syncStatusBtn) {
      syncStatusBtn.addEventListener("click", () => {
        $("#shortcut-modal").hidden = true;
        $("#search-modal").hidden = true;
        $("#wb-import-modal").hidden = true;
        $("#setting-auto-submit").checked = Boolean(state.settings.autoSubmitSingle);
        $("#setting-shuffle-options").checked = Boolean(state.settings.shuffleOptions);
        populateSyncModalFields();
        $("#data-modal").hidden = false;
        const panel = $("#sync-panel");
        if (panel) panel.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }

    const origDataModalBtn = $("#btn-open-data-modal");
    if (origDataModalBtn) {
      origDataModalBtn.addEventListener("click", populateSyncModalFields);
    }

    const savePushBtn = $("#btn-sync-save-push");
    if (savePushBtn) {
      savePushBtn.addEventListener("click", async () => {
        const parsedRepo = parseRepoInput($("#sync-repo-input").value);
        if (!parsedRepo) {
          updateSyncStatusUI("error", "仓库格式错误，请填写 owner/repo（例如 KumaBro/labor-edu-quiz-memory）");
          return;
        }
        const pathVal = String($("#sync-path-input").value || "").trim().replace(/^\/+/, "") || "progress.json";
        const tokenVal = String($("#sync-token-input").value || "").trim();
        const autoVal = Boolean($("#sync-auto-toggle").checked);
        syncCfg = {
          ...syncCfg,
          owner: parsedRepo.owner,
          repo: parsedRepo.repo,
          path: pathVal,
          token: tokenVal,
          autoSync: autoVal,
          lastSha: "",
        };
        saveSyncCfg();
        if (!tokenVal) {
          updateSyncStatusUI("idle", "已清除 Token，当前使用浏览器本地记忆。");
          showToast("已保存设置（未填写 Token，仅本地记忆）");
          return;
        }
        await pullAndMergeFromCloud(false);
      });
    }

    const pullBtn = $("#btn-sync-pull-now");
    if (pullBtn) {
      pullBtn.addEventListener("click", async () => {
        const parsedRepo = parseRepoInput($("#sync-repo-input").value);
        const tokenVal = String($("#sync-token-input").value || "").trim();
        if (!parsedRepo || !tokenVal) {
          updateSyncStatusUI("error", "请先填写仓库地址和 Fine-grained Token。");
          return;
        }
        syncCfg.owner = parsedRepo.owner;
        syncCfg.repo = parsedRepo.repo;
        syncCfg.path = String($("#sync-path-input").value || "").trim().replace(/^\/+/, "") || "progress.json";
        syncCfg.token = tokenVal;
        syncCfg.lastSha = "";
        saveSyncCfg();
        await pullAndMergeFromCloud(false);
      });
    }

    const clearTokBtn = $("#btn-sync-clear-token");
    if (clearTokBtn) {
      clearTokBtn.addEventListener("click", () => {
        syncCfg.token = "";
        syncCfg.lastSha = "";
        syncCfg.lastSyncAt = 0;
        saveSyncCfg();
        populateSyncModalFields();
        showToast("已清除本机保存的 GitHub Token");
      });
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && syncDirty && syncCfg.token && syncCfg.autoSync !== false) {
        if (syncPushTimer) {
          clearTimeout(syncPushTimer);
          syncPushTimer = null;
        }
        pushToCloud(true);
      }
    });
  }

  function init() {
    state = loadState();
    applyTheme();
    populateDynamicBankLabels();
    updateHeaderAndBanner();
    buildQueue(false);
    bindEvents();
    bindLockAndSyncEvents();
    renderPractice();
    populateSyncModalFields();
    appInitialized = true;

    if (isSessionUnlocked()) {
      unlockAppUI();
    } else {
      showLockScreen();
    }

    if (loadFailed) {
      showToast("读取本地存储异常，已暂停自动保存以保护原数据不被覆盖");
    } else if (initialMigrationCount > 0) {
      showToast(`已自动合并 ${initialMigrationCount} 道重复题的刷题记忆（题库精简为 ${BANK.length} 题）`);
    }
  }

  init();
})();
