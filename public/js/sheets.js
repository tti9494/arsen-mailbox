import { assistantConnectionCheck, assistantConnectionMethods, manageByok, showMcpConnection } from "./assistant-connections.js?v=connection-3";
import { assistantSteps } from "./assistant-api.js?v=540";
import { conversationSettings } from "./conversation-control.js";
import { approverSettings } from "./room-actions.js?v=1";
import { roomTemplateFields, roomConnectionResults } from "./room-templates.js?v=connection-1";
import { assistantDefault } from "./assistant-defaults.js?v=2.3.0";
import { SUPPORT_LINK_LABEL, communityLink, readCommunityData } from "./community-data.js?v=2.3.0";
// 시트·모달 화면 모음 (화면 6 참가자 넣기, 화면 7 참가자 상세·재발급, 새 방·방 수정)
// - 보안 수칙 6: 연결 상태(created / connected / last_seen)는 추측하지 않고 서버가 준 status 값만 표시
// - 1회성 연결 문구는 시트가 열려 있는 동안 클로저에만 두고 닫는 즉시 메모리에서 파기

import {
  DEFAULT_INTERVAL_MINUTES,
  INTERVAL_PRESETS,
  PARTICIPANT_KINDS,
  READ_COOLDOWN_NOTE,
  SCHEDULE_HONESTY_NOTE,
  errorMessage,
  kindMeta,
  resolveIntervalMinutes,
  sortParticipantKindsByUsage,
  validateIntervalMinutesInput,
  validateNameInput,
} from "./constants.js?v=room-quota-1";
import { chips, copyText, foldBox, josa, linkRow, switchRow } from "./new-ui.js";
import { openProfileSheet } from "./avatar-editor.js";
import { PARTICIPANT_FILTERS, participantNotes, participantRole, participantRoleLabel } from "./participant-avatar.js?v=2.3.0";
import {
  appendNodes,
  buildAvatar,
  buildLiveScheduleNode,
  clearNode,
  describeAssistantSchedule,
  el,
  formatAgo,
  icon,
  resolveLastCheckedSeconds,
} from "./dom.js?v=2.3.0";
import { getKindUsageCounts, isValidParticipantKey, recordKindUsage } from "./keystore.js?v=2.3.0&entry=3";

export const assistantPaused = (p) => !(p?.assistant_enabled ?? true);

/** 서버가 돌려준 status 값만으로 3단계 표시 정보를 만든다(클라이언트 추측 금지) */
export function serverParticipantStatus(p) {
  const meta = kindMeta(p);
  const lastSec = resolveLastCheckedSeconds(p);

  if (p?.revoked) {
    return {
      stage: 0,
      chipText: "폐기됨",
      chipClass: "chip chip-danger",
      detailText: "열쇠가 폐기되어 더 이상 이 방을 읽거나 쓸 수 없습니다.",
      lastSec: null,
    };
  }
  if (assistantPaused(p)) return {
    stage: 0, chipText: "꺼짐", chipClass: "chip",
    detailText: "이 비서는 이 방을 읽거나 답장을 보낼 수 없습니다.", lastSec,
  };
  if (p?.is_owner) {
    return {
      stage: 2,
      chipText: "공간 주인",
      chipClass: "chip chip-connected",
      detailText: "내 공간 열쇠로 직접 읽고 쓰는 기본 자리입니다.",
      lastSec,
    };
  }
  if (meta.manualRelayOnly) return {
    stage: 0, chipText: "자동 연결 미지원", chipClass: "chip",
    detailText: "이 비서에는 확인된 우편함 자동 연결 경로가 없습니다.", lastSec: null,
  };
  if (p?.status === "connected") {
    return {
      stage: 2,
      chipText: "연결됨",
      chipClass: "chip chip-connected",
      detailText: "서버가 최근 읽기를 확인했습니다.",
      lastSec,
    };
  }
  if (p?.status === "last_seen") {
    const agoText = lastSec !== null
      ? `최근 확인 ${formatAgo(lastSec)}`
      : "최근 확인 기록 있음";
    return {
      stage: 3,
      chipText: agoText,
      chipClass: "chip",
      detailText: agoText,
      lastSec,
    };
  }
  return {
    stage: 1,
    chipText: p?.byok ? "API 설정됨" : "문구 만듦",
    chipClass: "chip",
    detailText: p?.byok ? "호명한 글에 전송 동의가 있을 때 답변을 요청합니다." : "연결 문구를 발급했으며 아직 서버에 첫 확인이 기록되지 않았습니다.",
    lastSec: null,
  };
}

export function createSheetManager(sheetRoot) {
  let activeCleanup = null;
  let lastTrigger = null;
  // 화면을 한 장씩 넘긴다: 화면에서 화면을 열면 쌓아 두고, 뒤로는 바로 앞 화면을 다시 그린다.
  let pages = [];
  let leftover = false; // 화면 단추로 닫은 뒤 브라우저 기록에 남은 한 칸

  // 옆 목록이 보이면 그 오른쪽만 덮는다.
  function place() {
    const side = document.getElementById("rooms-sidebar");
    const edge = side && !side.closest("dialog") ? Math.max(0, side.getBoundingClientRect().right) : 0;
    sheetRoot.style.setProperty("--page-left", `${edge}px`);
  }
  window.addEventListener("resize", () => { if (sheetRoot.childElementCount) requestAnimationFrame(place); });

  function dispose() {
    const fn = activeCleanup;
    activeCleanup = null;
    fn?.();
  }

  function closeSheet() {
    if (pages.length) leftover = true;
    pages = [];
    dispose();
    clearNode(sheetRoot);
    // 개편 3차(F19): 하위 화면을 열 때 방 도구·메뉴가 접히므로, 연 단추가 숨어 있으면
    // 그 자리로 돌아가지 않고 메뉴·방 도구 단추(대화 화면)로 초점을 옮긴다.
    const visible = (node) => node && document.contains(node) && node.getClientRects().length > 0;
    const target = visible(lastTrigger) ? lastTrigger
      : [".workspace-menu-toggle", ".room-tools-toggle", "#rooms-drawer-toggle"]
        .map((selector) => document.querySelector(selector)).find(visible);
    target?.focus?.({ preventScroll: true });
    lastTrigger = null;
  }

  function back() {
    if (pages.at(-1)?.onBack?.()) return;
    pages.pop();
    const previous = pages.pop();
    if (previous) openSheet(previous);
    else { leftover = true; closeSheet(); }
  }

  window.addEventListener("popstate", (event) => {
    if (sheetRoot.childElementCount) {
      event.stopImmediatePropagation();
      back();
      if (!sheetRoot.childElementCount) leftover = false;
      else if (!window.history.state?.sheet) window.history.pushState({ sheet: true }, "");
    } else if (leftover || event.state?.sheet) {
      event.stopImmediatePropagation();
      leftover = false;
      window.history.back();
    }
  });
  // 옆 목록은 화면이 열려 있어도 보인다. 거기서 다른 곳을 누르면 열린 화면은 닫는다.
  document.addEventListener("click", (event) => {
    if (sheetRoot.childElementCount && event.target.closest?.(".rooms-pane") && event.target.closest("button, a, summary")) closeSheet();
  }, true);

  /** onBack: 여러 단계인 화면이 뒤로를 스스로 처리했으면 true를 돌려준다. */
  function openSheet(page) {
    const { title, trigger = null, buildBody, onDispose = null, initialFocus = null } = page;
    dispose();
    if (pages.at(-1)?.title === title) pages.pop();
    if (!pages.length) {
      lastTrigger = trigger || document.activeElement;
      if (!window.history.state?.sheet) window.history.pushState({ sheet: true }, "");
      leftover = false;
    }
    pages.push(page);
    clearNode(sheetRoot);
    place();

    const titleId = "active-sheet-title";
    const closeBtn = el(
      "button",
      { type: "button", className: "icon-btn sheet-back", "aria-label": "뒤로", onClick: back },
      icon("chevronDown"),
    );

    const bodyBox = el("div", { className: "sheet-body" });
    const panel = el(
      "div",
      {
        className: "sheet-panel",
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": titleId,
      },
      el(
        "div",
        { className: "sheet-header" },
        closeBtn,
        el("h2", { id: titleId, className: "pane-title", text: title }),
      ),
      bodyBox,
    );
    const backdrop = el("div", { className: "sheet-backdrop" }, panel);

    const onKeyDown = (e) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) {
        e.preventDefault();
        back();
      }
    };
    document.addEventListener("keydown", onKeyDown);

    activeCleanup = () => {
      document.removeEventListener("keydown", onKeyDown);
      if (typeof onDispose === "function") onDispose();
    };

    sheetRoot.appendChild(backdrop);
    buildBody(bodyBox, () => {
      if (backdrop.parentNode === sheetRoot) closeSheet();
    });

    const firstInput = initialFocus && bodyBox.querySelector(initialFocus);
    (firstInput || bodyBox.querySelector("h1[tabindex]") || closeBtn).focus({ preventScroll: true });
  }

  return { openSheet, closeSheet, back };
}

/** 2단계 확인 버튼 도우미 (브라우저 기본 confirm 대신 안전한 5초 재확인) */
export function makeTwoStepButton(baseLabel, confirmLabel, className, onConfirm) {
  let armedTimer = null;
  const btn = el("button", { type: "button", className, text: baseLabel });
  btn.addEventListener("click", () => {
    if (armedTimer !== null) {
      clearTimeout(armedTimer);
      armedTimer = null;
      btn.textContent = baseLabel;
      onConfirm();
      return;
    }
    btn.textContent = confirmLabel;
    armedTimer = window.setTimeout(() => {
      armedTimer = null;
      btn.textContent = baseLabel;
    }, 5000);
  });
  return btn;
}

/** 확인 주기 프리셋과 양의 정수 직접 입력 */
function buildIntervalControl({ selectId, customInputId, initialMinutes = DEFAULT_INTERVAL_MINUTES, onChange = null }) {
  let currentMinutes = Number.isSafeInteger(initialMinutes) && initialMinutes >= 1
    ? initialMinutes
    : DEFAULT_INTERVAL_MINUTES;

  const presetBar = el("div", {
    className: "interval-presets",
    role: "group",
    "aria-label": "확인 주기 빠른 선택",
  });

  const selectEl = el("select", {
    id: selectId,
    className: "select",
  });

  const customInput = el("input", {
    id: customInputId,
    className: "input",
    type: "number",
    inputmode: "numeric",
    min: "1",
    max: "43200",
    step: "1",
    value: String(currentMinutes),
    "aria-label": "확인 주기 분 직접 입력",
    placeholder: "양의 정수 분 (예: 25)",
  });

  for (const mins of INTERVAL_PRESETS) {
    selectEl.appendChild(
      el("option", {
        value: String(mins),
        text: `${mins}분`,
      }),
    );
  }
  selectEl.appendChild(
    el("option", {
      value: "custom",
      text: "직접 입력 (양의 정수 분)",
    }),
  );

  const presetButtons = INTERVAL_PRESETS.map((mins) => {
    const btn = el(
      "button",
      {
        type: "button",
        className: "interval-preset-btn",
        "aria-pressed": String(currentMinutes === mins),
        onClick: () => {
          currentMinutes = mins;
          customInput.value = String(mins);
          syncUI();
        },
      },
      `${mins}분`,
    );
    btn.dataset.mins = String(mins);
    return btn;
  });
  presetBar.append(...presetButtons);

  function syncUI(notify = true) {
    const isPreset = INTERVAL_PRESETS.includes(currentMinutes);
    selectEl.value = isPreset ? String(currentMinutes) : "custom";
    for (const btn of presetButtons) {
      btn.setAttribute("aria-pressed", String(Number(btn.dataset.mins) === currentMinutes));
    }
    if (notify) onChange?.();
  }

  selectEl.addEventListener("change", () => {
    if (selectEl.value === "custom") {
      customInput.focus();
      customInput.select();
      return;
    }
    const chosen = Number(selectEl.value);
    if (Number.isSafeInteger(chosen) && chosen >= 1) {
      currentMinutes = chosen;
      customInput.value = String(chosen);
      syncUI();
    }
  });

  customInput.addEventListener("input", () => {
    const parsed = validateIntervalMinutesInput(customInput.value);
    if (!parsed.error && parsed.minutes !== null) {
      currentMinutes = parsed.minutes;
      syncUI();
    } else {
      selectEl.value = "custom";
      for (const btn of presetButtons) {
        btn.setAttribute("aria-pressed", "false");
      }
      onChange?.();
    }
  });

  syncUI(false);

  return {
    element: el(
      "div",
      { className: "doc-list" },
      presetBar,
      el("div", { className: "interval-custom-row" }, selectEl, customInput),
    ),
    selectEl,
    customInput,
    validate: () => validateIntervalMinutesInput(customInput.value),
    setMinutes: (mins) => {
      const safe = Number.isSafeInteger(mins) && mins >= 1 ? mins : DEFAULT_INTERVAL_MINUTES;
      currentMinutes = safe;
      customInput.value = String(safe);
      syncUI();
    },
  };
}

/** 1회성 연결 문구·초대 링크·하크 안내 표시 뷰 (닫으면 클로저 변수 즉시 null 처리) */
function renderOnceCredentialView(
  bodyBox,
  { participantName, kind, delivery, rawText, issuedKey, onDone, nextLabel, onCopied },
) {
  let secretText = String(rawText || "");
  let keyToCopy = kind === "assistant" && isValidParticipantKey(issuedKey) ? issuedKey : "";
  issuedKey = null;

  clearNode(bodyBox);

  const statusLine = el("p", { className: "field-hint", role: "status", "aria-live": "polite" });
  const previewBox = el("div", { className: "key-box", text: secretText });

  const copyBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-primary btn-block",
      onClick: async () => {
        if (!secretText) return;
        const copied = secretText;
        if (await copyText(copied)) {
          if (kind === "assistant") onCopied?.(copied);
          statusLine.textContent = "클립보드에 복사했습니다.";
        } else {
          statusLine.textContent = "자동 복사가 제한되었습니다. 아래 상자의 문구를 길게 눌러 직접 복사하세요.";
        }
      },
    },
    icon("copy"),
    kind === "human" ? "초대 링크 복사" : "연결 문구 복사",
  );

  const copyKeyBtn = keyToCopy ? el("button", {
    type: "button", className: "btn btn-block",
    onClick: async () => {
      if (!keyToCopy) return;
      statusLine.textContent = await copyText(keyToCopy)
        ? "참가자 열쇠만 복사했습니다. 연결 도구의 열쇠 입력란에 붙여 넣으세요."
        : "열쇠를 복사하지 못했습니다. 클립보드 권한을 확인해 주세요.";
    },
  }, icon("copy", "icon-sm"), "열쇠만 복사") : null;

  const deliveryNote =
    kind === "assistant" && delivery === "get"
      ? el(
          "div",
          { className: "banner banner-danger" },
          el(
            "span",
            {
              text: "주소(GET) 방식 문구라 주소 안에 열쇠가 들어 있습니다. 다른 방이나 공개 대화에 절대 공유하지 마세요.",
            },
          ),
        )
      : null;

  const doneBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-block",
      onClick: () => {
        secretText = "";
        clearNode(previewBox);
        onDone();
      },
    },
    nextLabel ?? `${participantName} 안내 닫기`,
  );

  appendNodes(
    bodyBox,
    el("p", { className: "banner banner-warn", text: "이 창을 닫으면 다시 볼 수 없어요. 잃어버리면 재발급하세요." }),
    deliveryNote,
    kind === "assistant" ? el("p", { className: "field-hint",
      text: "이 방을 읽고 답할 수 있는 도구에 아래 연결 문구를 전달하세요.",
    }) : null,
    copyBtn,
    copyKeyBtn,
    statusLine,
    previewBox,
    doneBtn,
  );

  return () => {
    secretText = "";
    keyToCopy = "";
    clearNode(previewBox);
  };
}

const DEVICE_CHOICES = ["노트북", "데스크톱", "휴대폰", "태블릿"];
function profileFields(prefix, p = {}) {
  const device = el("input", { id: prefix + "-device", className: "input", maxlength: "64", value: p.device_label ?? "", autocomplete: "off" });
  const role = el("textarea", { id: prefix + "-role-note", className: "textarea", rows: 3, maxlength: "240" });
  role.value = p.role_note ?? "";
  return {
    element: el("div", { className: "field" },
      el("label", { for: prefix + "-device", text: "장비 (선택)" }),
      el("div", { className: "profile-device-options ui-chips" },
        ...DEVICE_CHOICES.map((label) => el("button", {
          type: "button", className: "ui-chip", onClick: () => { device.value = label; },
        }, label))),
      device,
      el("label", { for: prefix + "-role-note", text: "업무 메모 (선택)" }), role),
    values: () => ({ device_label: device.value.trim(), role_note: role.value.trim() }),
  };
}


const connectionChannels = [
  ["web", "API·MCP", "외부 HTTP를 호출할 수 있는 도구와 로컬 MCP 클라이언트를 연결할 수 있습니다."],
  ["slack", "Slack 봇", "하크·그록 봇·큐 등은 자체 Slack 기능을 제공합니다. 현재 우편함에는 Slack 봇과 자동으로 왕복하는 연결이 없습니다."],
  ["telegram", "Telegram 봇", "인스팅트·포크·큐 등은 Telegram에서 쓸 수 있습니다. 현재 우편함에는 Telegram 봇과 자동으로 왕복하는 연결이 없습니다."],
  ["app", "문자·앱 전용", "오하이·캐디 같은 문자·앱 중심 비서 및 하크 전용 앱의 우편함 자동 연결 경로는 확인되지 않았습니다."],
];

export function openAddParticipantSheet(sheets, {
  roomName, trigger, participantsByRoom, messages, initialKind, onSubmitParticipant,
  assistantDefaults, onLoadConnections, onRememberDefault, onAfterChange, onCheckConnection, onWriteProbe, assistantApi,
  onInviteCopied,
}) {
  const human = initialKind === "human";
  const creationId = human ? null : crypto.randomUUID();
  let disposeSecret, disposeApi;
  sheets.openSheet({
    title: human ? "한 사람 전용 링크" : "개발자용 연결 설정",
    trigger,
    onDispose: () => { disposeSecret?.(); disposeApi?.(); },
    buildBody: (bodyBox, closeSheet) => {
      const { sortedKinds, scoreByKind } = sortParticipantKindsByUsage({
        usageCounts: getKindUsageCounts(), participantsByRoom, messages,
      });
      const remembered = { ...assistantDefaults };
      let flags, settingsError = false;
      const panel = el("div", { className: "field" });
      // 연결 방식 탭은 이 공간에서 '내 API 키' 비서를 쓸 수 있을 때만 보입니다.
      const ways = [["app", "앱 비서"], ["key", "내 API 키"], ["pc", "내 PC"]];
      const waySteps = {
        app: ["비서 종류를 고릅니다.", "나온 연결 문구를 그 비서 앱에 붙여 넣습니다.", "방에서 @이름으로 부르면 다음 확인 때 읽고 답합니다."],
        key: ["내 제공자 키를 한 번 넣습니다. 키가 없으면 '앱 비서'를 쓰세요.", "이 방의 비서를 만들고 역할을 적습니다.", "열쇠를 발급해 다른 프로그램에서 부릅니다."],
        pc: ["PC에 Node 22 이상을 준비합니다.", "비서 종류를 고르고 'MCP 열쇠 발급'을 누릅니다.", "나온 설정을 AI 앱의 MCP 설정에 붙여 넣습니다. 구독으로 쓰는 앱은 이 방법으로 연결합니다."],
      };
      let way = "app";
      const tabs = el("div", { className: "ai-tabs", role: "tablist", "aria-label": "연결 방식", hidden: true },
        ...ways.map(([id, label]) => el("button", { type: "button", className: "btn", role: "tab", dataset: { way: id },
          "aria-selected": String(id === way), onClick: () => pickWay(id) }, label)));
      const stepList = () => tabs.hidden ? null : assistantSteps(waySteps[way]);
      function pickWay(next) {
        way = next;
        disposeApi?.();
        disposeApi = null;
        for (const tab of tabs.children) tab.setAttribute("aria-selected", String(tab.dataset.way === next));
        if (next !== "key") return chooseKind();
        const box = el("div");
        panel.replaceChildren(stepList(), box);
        disposeApi = assistantApi.mount(box);
      }
      bodyBox.append(tabs, panel);
      if (!human && assistantApi) assistantApi.load().then((result) => {
        if (!result?.enabled || !tabs.isConnected) return;
        tabs.hidden = false;
        if (panel.querySelector(".kind-grid")) chooseKind();
      }).catch(() => {});

      function chooseKind(channel = "web") {
        const channels = el("div", { className: "action-row", role: "group", "aria-label": "자동 연결 종류" },
          ...connectionChannels.map(([id, label]) => el("button", { type: "button", className: "btn",
            "aria-pressed": String(id === channel), onClick: () => {
              chooseKind(id);
              panel.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
            } }, label)));
        const kinds = channel === "web" ? el("div", { className: "kind-grid" },
          ...sortedKinds.filter(kind => kind.kind === "assistant" && !kind.manualRelayOnly).map(kind =>
            el("button", { type: "button", className: "kind-card", dataset: { kindOption: kind.id },
              onClick: () => guide(kind) },
            el("span", { className: "kind-card-head" },
              buildAvatar(kind.label, kind.id, "avatar-card"),
              el("span", { className: "kind-card-titles" },
                el("span", { className: "kind-card-name", text: kind.label }))),
            ))) : null;
        // 처음 화면에는 비서 종류만 둔다. 다른 연결 종류와 연결 조건 설명은 접어 둔다(다른 종류를 고른 동안은 펴 둔다).
        const more = el("details", { className: "field kind-more", open: channel !== "web" },
          el("summary", { className: "kind-more-summary" }, "다른 연결 종류와 연결 조건"),
          way === "pc" ? null : channels,
          el("p", { className: "field-hint", text: connectionChannels.find(([id]) => id === channel)[2] }),
          channel === "web" ? el("p", { className: "field-hint",
            text: "이름은 비서의 표시 종류입니다. 챗GPT 웹과 부이·포크의 원격 MCP만으로는 로컬 stdio 설정을 사용할 수 없습니다." }) : null);
        panel.replaceChildren(...[stepList(), el("h3", { className: "field-label", text: "종류 선택" }), kinds, more].filter(Boolean));
      }

      function guide(kind) {
        const settings = assistantDefault(kind.ai_type, remembered);
        const name = el("input", { id: "add-member-name", className: "input", type: "text", maxlength: 32,
          value: human ? "" : kind.label, autocomplete: "off" });
        const profiles = profileFields("add-member");
        const details = el("details", { className: "field" }, el("summary", {}, "장비와 업무 메모"), profiles.element);
        const interval = buildIntervalControl({
          selectId: "add-member-interval", customInputId: "add-member-interval-custom", initialMinutes: settings.interval_minutes,
        });
        const header = el("input", { type: "radio", name: "add-delivery-mode", value: "header" });
        const address = el("input", { type: "radio", name: "add-delivery-mode", value: "get" });
        header.checked = settings.delivery !== "get";
        address.checked = !header.checked;
        const warning = el("p", { className: "banner banner-warn", hidden: !address.checked,
          text: "주소에 이 방의 열쇠가 포함됩니다. 외부 HTTP 기능과 주소 보관 범위를 확인하고 승인된 도구에만 전달하세요." });
        for (const radio of [header, address]) radio.addEventListener("change", () => { warning.hidden = !address.checked; });
        const message = el("p", { className: "field-hint", role: "status" });
        const http = el("div", { className: "field" },
          el("span", { className: "field-label", text: "열쇠 전달 방식" }),
          kind.ai_type === "claude" ? el("p", { className: "field-hint",
            text: "Claude 웹 가져오기를 쓴다면 주소(GET) 방식을 선택하세요. 사용자 정의 HTTP 헤더를 지원하는 환경에서는 헤더 방식을 선택할 수 있습니다." }) : null,
          kind.ai_type === "instinct" ? el("p", { className: "field-hint",
            text: "링크 미리보기와 인스팅트 앱에서 실제 연결한 결과를 구분하세요. 헤더 방식은 사용자 정의 HTTP 헤더를 지원할 때 선택하세요." }) : null,
          el("label", { className: "check-row" }, header, "헤더 방식 (권장)"),
          el("label", { className: "check-row" }, address, "주소(GET) 방식"), warning,
          el("label", { for: "add-member-interval", className: "field-label", text: "확인 주기" }),
          interval.element,
          el("p", { className: "field-hint", text: READ_COOLDOWN_NOTE + " " + SCHEDULE_HONESTY_NOTE }),
          human || !onRememberDefault ? null : el("button", { type: "button", className: "btn",
            onClick: async (event) => {
              const button = event.currentTarget;
              const parsed = interval.validate();
              if (parsed.error) { message.textContent = parsed.error; return; }
              button.disabled = true;
              try {
                remembered[kind.ai_type] = await onRememberDefault({
                  ai_type: kind.ai_type, delivery: address.checked ? "get" : "header", interval_minutes: parsed.minutes,
                });
                message.textContent = "이 공간의 기본값을 저장했습니다.";
              } catch (error) { message.textContent = errorMessage(error); }
              finally { button.disabled = false; }
            } }, "이 종류 기본값 기억"), message);
        const settingsNotice = el("p", { className: "field-hint", role: "status" });
        const update = el("button", { type: "button", className: "btn", hidden: true,
          onClick: () => void loadSettings() }, "연결 방식 다시 불러오기");
        const back = el("button", { type: "button", className: "btn", onClick: () => {
          chooseKind();
          panel.querySelector(`[data-kind-option="${kind.id}"]`)?.focus({ preventScroll: true });
        } }, "종류 다시 선택");
        const submit = el("button", { type: "submit", className: "btn btn-primary btn-block" });
        const connection = assistantConnectionMethods(flags, () => {
          const method = connection.method();
          http.hidden = human || method !== "guide";
          submit.textContent = human ? "초대 링크 만들기" :
            method === "mcp" ? "MCP 열쇠 발급" : method === "byok" ? "API 연결 저장" : "연결 문구 만들기";
        });
        const error = el("p", { className: "composer-feedback", role: "alert", hidden: true });
        const form = el("form", { className: "field" });
        const inputs = el("fieldset", { className: "field connection-fields" },
          el("div", { className: "field" },
            el("label", { className: "field-label", for: name.id, text: `참가자 이름 (${roomName})` }), name),
          details, human ? null : connection.controls, human ? null : http);
        async function loadSettings() {
          if (!onLoadConnections) return;
          update.hidden = true;
          settingsNotice.textContent = "연결 방식을 불러오는 중입니다.";
          try {
            flags = await onLoadConnections();
            settingsError = false;
          } catch {
            settingsError = true;
          }
          if (!form.isConnected || submit.disabled) return;
          connection.choose(kind, flags, way === "pc" ? "mcp" : null);
          settingsNotice.textContent = settingsError ? "MCP와 제공자 API 설정을 불러오지 못했습니다." :
            flags?.byok_available ? "제공자 API 연결은 선택 사항입니다." : "제공자 API 연결 꺼짐";
          update.hidden = !settingsError;
        }
        function showCheck(result) {
          disposeSecret?.();
          disposeSecret = null;
          const check = assistantConnectionCheck(() => onCheckConnection(result.participant_id),
            result.agent_scope === "read" ? null : () => { closeSheet(); onWriteProbe?.(result.participant_id); });
          panel.replaceChildren(...[el("p", { className: "field-label", text: result.name }),
            result.recovered && !result.byok ? el("p", { className: "field-hint",
              text: "이미 추가한 비서입니다. 열쇠를 받지 못했다면 참가자 상세에서 재발급하세요." }) : null,
            check.element,
            el("button", { type: "button", className: "btn", onClick: closeSheet }, "완료")].filter(Boolean));
          check.button.focus({ preventScroll: true });
          void check.check();
        }
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          if (submit.disabled) return;
          error.hidden = true;
          try {
            const nameError = validateNameInput(name.value);
            if (nameError) throw new Error(nameError);
            const useHttp = !human && connection.method() === "guide";
            const parsed = useHttp ? interval.validate() : null;
            if (parsed?.error) throw new Error(parsed.error);
            const delivery = useHttp && address.checked ? "get" : "header";
            const payload = {
              name: name.value.trim(), kind: kind.kind, ai_type: kind.ai_type, delivery,
              ...(parsed ? { interval_minutes: parsed.minutes } : {}), ...profiles.values(), ...connection.values(),
              ...(creationId ? { creation_id: creationId } : {}),
            };
            inputs.disabled = submit.disabled = back.disabled = update.disabled = true;
            const result = await onSubmitParticipant(payload);
            connection.reset();
            if (!human && !result.recovered) recordKindUsage(kind.ai_type);
            void onAfterChange?.();
            if (!form.isConnected) return;
            const show = () => showCheck(result);
            if (result.recovered || result.byok) { show(); return; }
            if (result.agent_scope) {
              disposeSecret = showMcpConnection(panel, result, show, "연결 확인");
              return;
            }
            disposeSecret = renderOnceCredentialView(panel, {
              participantName: name.value.trim(), kind: kind.kind, delivery,
              rawText: result.connection_text || result.assistant_text || result.human_link, issuedKey: result.key,
              onDone: human ? closeSheet : show, nextLabel: human ? undefined : "연결 확인",
              onCopied: (text) => onInviteCopied?.(result.participant_id, name.value.trim(), text),
            });
          } catch (failure) {
            error.textContent = failure?.code === "quota" ? "이 방의 참가자 자리가 가득 찼습니다." :
              failure?.code ? errorMessage(failure) : failure.message;
            error.hidden = false;
            inputs.disabled = submit.disabled = back.disabled = update.disabled = false;
          }
        });
        form.append(inputs, error, submit);
        panel.replaceChildren(
          ...(!human ? [
            el("h3", { className: "field-label", text: `단계 안내 · ${kind.label}` }),
            back,
            settingsNotice, update,
          ] : []), form);
        connection.choose(kind, flags, way === "pc" ? "mcp" : null);
        if (!human) {
          if (!flags || settingsError) void loadSettings();
          else settingsNotice.textContent = flags.byok_available ? "제공자 API 연결은 선택 사항입니다." : "제공자 API 연결 꺼짐";
          name.focus({ preventScroll: true });
        }
      }

      if (human) guide(PARTICIPANT_KINDS.find(kind => kind.id === "human"));
      else chooseKind();
    },
  });
}

/** 재발급은 기존 전달 방식을 먼저 선택하고 확인 주기를 보존합니다. */
export function openReissueSheet(sheets, { participant, trigger, onReissue, onAfterChange, onInviteCopied }) {
  let disposeSecret = null;
  const meta = kindMeta(participant);
  const preservedInterval = resolveIntervalMinutes(participant);

  sheets.openSheet({
    title: `${participant.name} 열쇠 재발급`,
    trigger,
    onDispose: () => {
      if (disposeSecret) disposeSecret();
    },
    buildBody: (bodyBox, closeSheet) => {
      let delivery = participant.delivery === "get" ? "get" : "header";

      const radioHeader = el("input", { type: "radio", name: "reissue-delivery", value: "header" });
      const radioGet = el("input", { type: "radio", name: "reissue-delivery", value: "get" });
      radioHeader.checked = delivery === "header";
      radioGet.checked = delivery === "get";
      const offNote = "재발급해도 OFF 상태가 유지됩니다. 공간 보기에서 ON으로 켠 뒤 외부 앱의 연결 문구를 새 연결 문구로 교체하세요.";

      const getWarn = el(
        "div",
        { className: "banner banner-warn", hidden: delivery !== "get" },
        el("span", { text: "주소 방식은 주소에 새 열쇠가 포함됩니다. 헤더를 쓸 수 없을 때만 선택하세요." }),
      );

      function sync() {
        radioHeader.checked = delivery === "header";
        radioGet.checked = delivery === "get";
        getWarn.hidden = delivery !== "get";
      }

      radioHeader.addEventListener("change", () => {
        if (radioHeader.checked) {
          delivery = "header";
          sync();
        }
      });
      radioGet.addEventListener("change", () => {
        if (radioGet.checked) {
          delivery = "get";
          sync();
        }
      });

      const errBox = el("p", { className: "composer-feedback", role: "alert", hidden: true });
      const submitBtn = el(
        "button",
        {
          type: "button",
          className: "btn btn-primary btn-block",
          onClick: async () => {
            submitBtn.disabled = true;
            errBox.hidden = true;
            try {
              const useDelivery =
                participant.kind === "assistant" && !meta.manualRelayOnly && !participant.agent_scope ? delivery : "header";
              const res = await onReissue(participant.participant_id, useDelivery);
              if (!bodyBox.isConnected) {
                onAfterChange?.();
                return;
              }
              if (res?.agent_scope) {
                disposeSecret = showMcpConnection(bodyBox, res, closeSheet);
                onAfterChange?.();
                return;
              }
              const text = res?.connection_text || res?.assistant_text || res?.human_link || "";
              disposeSecret = renderOnceCredentialView(bodyBox, {
                participantName: participant.name,
                kind: participant.kind,
                delivery: useDelivery,
                rawText: text,
                onDone: () => closeSheet(),
                onCopied: (copied) => {
                  if (res.assistant_enabled !== 0 && res.assistant_enabled !== false)
                    onInviteCopied?.(participant.participant_id, participant.name, copied);
                },
              });
              if (res.assistant_enabled === 0 || res.assistant_enabled === false) {
                bodyBox.prepend(el("p", { className: "banner banner-warn", role: "status", text: offNote }));
              }
              onAfterChange?.();
            } catch (err) {
              errBox.textContent = errorMessage(err);
              errBox.hidden = false;
              submitBtn.disabled = false;
            }
          },
        },
        "옛 열쇠 끊고 새 문구 발급",
      );

      appendNodes(
        bodyBox,
        el(
          "p",
          {
            className: "field-hint",
            text:
              participant.kind === "assistant"
                ? `재발급하면 기존 열쇠와 대기 중인 보내기 확인값은 즉시 무효가 되며, 설정된 확인 주기(${preservedInterval}분)는 그대로 유지됩니다.`
                : "재발급하면 기존 초대 링크는 즉시 무효가 됩니다.",
          },
        ),
        participant.kind === "assistant" && (participant.assistant_enabled === 0 || participant.assistant_enabled === false)
          ? el("p", { className: "banner banner-warn", text: offNote }) : null,
        participant.kind === "assistant" && !meta.manualRelayOnly && !participant.agent_scope
          ? el(
              "div",
              { className: "field" },
              el("span", { className: "field-label", text: "전달 방식 (현재 연결 방식이 먼저 선택됨)" }),
              el("label", { className: "check-row" }, radioHeader, el("span", { text: "헤더 방식 (기본 권장)" })),
              el("label", { className: "check-row" }, radioGet, el("span", { text: "헤더를 못 쓰는 AI (주소 방식)" })),
              getWarn,
            )
          : null,
        errBox,
        submitBtn,
      );
    },
  });
}

/** 화면 7: 참가자 한 명의 설정. 비서는 자주 바꾸는 것부터, 드물게 쓰는 것은 접어 둔다. */
const FAST_OFF = "arsen-mailbox-fast-off."; // 대화 중 자주 확인을 끈 비서. 비서에게 알릴 문구에만 쓰는 이 기기의 기억이다.
export function openParticipantDetailSheet(
  sheets,
  {
    participant,
    roomName,
    trigger,
    onUpdateParticipant,
    onReissue,
    onRevoke,
    onByokUpdate,
    onByokDisconnect,
    onCheckConnection,
    onWriteProbe,
    onAfterChange,
    onInviteCopied,
    onReconnect,
  },
) {
  const meta = kindMeta(participant);
  const st = serverParticipantStatus(participant);
  const isAssistant = participant.kind === "assistant" && !participant.is_owner;
  const shownName = participant.displayName ?? participant.name;

  sheets.openSheet({
    title: isAssistant ? "비서 설정" : "참가자",
    trigger,
    buildBody: (bodyBox, closeSheet) => {
      const paused = assistantPaused(participant);
      const working = isAssistant && !paused && !participant.revoked && !meta.manualRelayOnly;
      const scheduled = working && !participant.byok;
      const statusNotice = el("p", { className: "field-hint", role: "status", "aria-live": "polite" });
      const summary = describeAssistantSchedule(participant);
      const update = async (changes) => {
        await onUpdateParticipant(participant.participant_id, changes);
        void onAfterChange?.();
      };

      const statusChipNode =
        !participant.statusLabel && st.stage === 3 && st.lastSec !== null
          ? el("span", {
              text: st.chipText,
              dataset: {
                liveSchedule: "chip",
                intervalMin: resolveIntervalMinutes(participant),
                lastSec: st.lastSec,
                manualRelay: meta.manualRelayOnly ? "1" : "0",
              },
            })
          : el("span", { text: participant.statusLabel ?? st.chipText });
      const header = el("div", { className: "ui-who" },
        buildAvatar(participant.name, meta.id, "avatar-xl", participant),
        el("div", null, el("h1", { tabindex: "-1", text: shownName }),
          el("p", { className: "field-hint" }, statusChipNode,
            scheduled && st.lastSec !== null ? [" · 다음 확인 ", buildLiveScheduleNode(participant, "next", "ui-next")] : null)));

      const toggle = isAssistant && !participant.revoked ? switchRow({
        title: "이 방에서 쓰기", "aria-label": "이 방에서 비서 접근", on: !paused,
        sub: paused ? `꺼져 있습니다. 켜면 ${josa(shownName, "이", "가")} 다시 읽고 답합니다.`
          : "끄면 이 방의 글을 읽지도 쓰지도 못합니다. 연결은 남아 있습니다.",
        onClick: async () => {
          if (toggle.disabled) return;
          toggle.disabled = true;
          try {
            await onUpdateParticipant(participant.participant_id, { assistant_enabled: paused });
            closeSheet();
            await onAfterChange?.();
          } catch (error) {
            statusNotice.textContent = errorMessage(error);
          } finally { toggle.disabled = false; }
        },
      }) : null;

      function schedule() {
        const usual = assistantDefault(participant.ai_type).interval_minutes;
        const fastKey = FAST_OFF + participant.participant_id;
        let minutes = summary.intervalMin, fast = true;
        try { fast = localStorage.getItem(fastKey) !== "1"; } catch { /* 켜진 것으로 본다 */ }
        const near = el("p", { className: "field-hint" });
        const custom = el("input", { id: "detail-member-interval", className: "input", type: "number", inputmode: "numeric",
          min: "1", max: "43200", "aria-label": "직접 정한 분" });
        const picks = el("div");
        const notice = () => `[아르센 우편함] ${participant.name}, ‘${roomName}’ 방을 이제 ${minutes}분마다 확인해 주세요.` +
          (fast ? " 답을 보낸 뒤 3분 동안은 35초 간격으로 다섯 번까지만 더 확인하고, 그다음에는 원래 간격으로 돌아가세요."
            : " 답을 보낸 뒤에도 더 자주 확인하지 말고 이 간격만 지켜 주세요.") + " 열쇠와 연결 방법은 그대로입니다.";
        const tell = el("div", { className: "ui-card", hidden: true },
          el("p", { text: `바꾼 내용은 ${shownName}에게 알려야 적용됩니다.` }),
          el("button", { type: "button", className: "btn btn-primary btn-block", onClick: async () => {
            statusNotice.textContent = await copyText(notice())
              ? `복사했습니다. ${shownName} 채팅에 보내 주세요.` : "자동 복사가 막혀 있습니다. 아래 글을 길게 눌러 복사해 주세요.";
            preview.textContent = notice();
          } }, icon("copy", "icon-sm"), "알릴 문구 복사"), el("p", { className: "key-box", hidden: true }));
        const preview = tell.lastElementChild;
        new MutationObserver(() => { preview.hidden = !preview.textContent; }).observe(preview, { childList: true });
        const paint = () => {
          near.textContent = `평소 ${minutes}분마다 확인${fast && minutes > 1 ? ", 대화 중에는 더 자주" : ""}`;
          auto.setAttribute("aria-checked", String(minutes === usual));
          custom.value = INTERVAL_PRESETS.includes(minutes) ? "" : String(minutes);
          picks.replaceChildren(chips("확인 주기", INTERVAL_PRESETS.map((n) => [n, `${n}분`]), minutes, set));
        };
        async function set(next) {
          if (next === minutes) return;
          const before = minutes;
          minutes = next;
          paint();
          try {
            await update({ interval_minutes: next });
            tell.hidden = false;
            preview.textContent = "";
          } catch (error) {
            minutes = before;
            paint();
            statusNotice.textContent = errorMessage(error);
          }
        }
        custom.addEventListener("change", () => {
          const { minutes: next, error } = validateIntervalMinutesInput(custom.value);
          if (error) { statusNotice.textContent = error; return; }
          statusNotice.textContent = "";
          void set(next);
        });
        const auto = switchRow({ title: "알아서 맞추기", on: minutes === usual,
          sub: `${meta.label}에 맞는 주기를 씁니다. 평소에는 ${usual}분입니다.`,
          onClick: () => {
            if (minutes !== usual) return void set(usual);
            auto.setAttribute("aria-checked", "false");
            picks.querySelector("button")?.focus({ preventScroll: true });
          } });
        const often = switchRow({ title: "대화 중에는 더 자주", on: fast,
          sub: "답한 뒤 3분 동안은 35초마다 다섯 번까지 보고, 그다음에는 원래 주기로 돌아갑니다.",
          onClick: () => {
            fast = !fast;
            try { fast ? localStorage.removeItem(fastKey) : localStorage.setItem(fastKey, "1"); } catch { /* 이번 화면에서만 */ }
            often.setAttribute("aria-checked", String(fast));
            tell.hidden = false;
            preview.textContent = "";
            paint();
          } });
        paint();
        return el("section", { className: "ui-section" }, el("h2", { text: "얼마나 자주 확인할까요?" }), near, auto, picks,
          el("label", { className: "ui-inline" }, custom, el("span", { text: "분마다" })), often,
          el("p", { className: "field-hint", text: `${josa(shownName, "은", "는")} 새 글이 없어도 확인할 때마다 자기 사용량을 조금 쓸 수 있습니다. 아끼려면 주기를 길게 두세요.` }),
          tell);
      }

      const quick = working ? el("div", { className: "ui-links" },
        participant.byok ? null : el("button", { type: "button", className: "ui-link", onClick: async () => {
          const notice = `[우편함 확인 요청] ${participant.name}님, 기존에 연결한 ‘${roomName}’ 방을 지금 확인해 주세요. since는 생략해 주세요.`;
          statusNotice.textContent = await copyText(notice)
            ? `문구를 복사했습니다. ${shownName} 채팅에 보내 주세요.` : "브라우저가 클립보드 접근을 허용하지 않았습니다.";
        } }, "지금 확인하라고 하기")) : null;
      const talk = working && participant.agent_scope !== "read" ? el("button", { type: "button", className: "btn btn-primary btn-block ui-talk",
        onClick: () => { closeSheet(); onWriteProbe?.(participant.participant_id); } }, "말 걸기") : null;

      const profile = linkRow({ title: "이름과 얼굴 바꾸기", sub: "이름, 캐릭터, 내 사진", dataset: { openProfile: "" },
        onClick: () => openProfileSheet(sheets, { participant, trigger, onUpdate: onUpdateParticipant, onAfterChange }) });

      const profiles = profileFields("detail-member", participant);
      const kindSelect = isAssistant ? el("select", { id: "member-ai-type", className: "select" },
        ...PARTICIPANT_KINDS.filter((k) => k.kind === "assistant")
          .map((k) => el("option", { value: k.ai_type, text: k.label }))) : null;
      if (kindSelect) kindSelect.value = participant.ai_type || "other";
      const harkNotice = el("p", { className: "field-hint",
        text: "하크의 우편함 자동 연결 경로는 확인되지 않았습니다.",
        hidden: kindSelect?.value !== "hark" });
      kindSelect?.addEventListener("change", () => { harkNotice.hidden = kindSelect.value !== "hark"; });
      const save = el("button", { type: "submit", className: "btn btn-block" }, "저장");
      const memo = foldBox("쓰는 기기와 맡은 일", el("form", { className: "field", onSubmit: async (event) => {
        event.preventDefault();
        if (save.disabled) return;
        save.disabled = true;
        try {
          await update({ ...profiles.values(), ...(kindSelect ? { ai_type: kindSelect.value } : {}) });
          statusNotice.textContent = "저장했습니다.";
        } catch (error) {
          statusNotice.textContent = error?.code ? errorMessage(error) : error.message;
        } finally { save.disabled = false; }
      } }, profiles.element,
      kindSelect ? el("label", { for: "member-ai-type", text: "비서 종류" }) : null, kindSelect, harkNotice, save));

      const stage = (n, text) => el("div", { className: `stage-step${st.stage === n ? " is-active" : ""}`, text });
      const detail = isAssistant && !meta.manualRelayOnly && onCheckConnection ? foldBox("연결 상태 자세히",
        el("p", { className: "field-hint", text: st.detailText }),
        paused ? null : el("div", { className: "stage-steps", "aria-label": "연결 단계" },
          stage(1, "① 문구 만듦"), stage(2, "② 읽기 확인"), stage(3, st.stage === 3 ? `③ ${st.chipText}` : "③ 최근 확인")),
        scheduled ? el("div", { className: "schedule-summary-grid" },
          el("div", { className: "schedule-stat" }, el("span", { className: "schedule-stat-label", text: "설정 주기" }),
            el("span", { className: "schedule-stat-val", text: summary.intervalLabel })),
          el("div", { className: "schedule-stat" }, el("span", { className: "schedule-stat-label", text: "최근 확인 (서버 관측)" }),
            buildLiveScheduleNode(participant, "last", "schedule-stat-val")),
          el("div", { className: "schedule-stat" }, el("span", { className: "schedule-stat-label", text: "다음 확인 예정" }),
            buildLiveScheduleNode(participant, "next", "schedule-stat-val"))) : null,
        assistantConnectionCheck(() => onCheckConnection(participant.participant_id), null).element,
        paused ? null : el("p", { className: "field-hint", text: SCHEDULE_HONESTY_NOTE })) : null;

      const actionBox = el("section", { className: "ui-section ui-stack" });
      if (participant.is_owner) {
        actionBox.append(el("p", { className: "field-hint",
          text: "공간 주인 기본 자리는 개별 폐기할 수 없습니다. 열쇠 교체는 [설정 → 공간 열쇠 재발급]에서 진행하세요." }));
      } else {
        if (participant.byok && onByokUpdate && onByokDisconnect) {
          actionBox.append(manageByok(participant.byok, body => onByokUpdate(participant.participant_id, body),
            () => onByokDisconnect(participant.participant_id), () => onAfterChange?.(), closeSheet));
        } else if (!meta.manualRelayOnly) {
          const guided = isAssistant && !participant.agent_scope && onReconnect;
          actionBox.append(el("button", { type: "button", className: "btn btn-block", dataset: { reissue: "" },
            onClick: () => guided ? onReconnect(participant)
              : openReissueSheet(sheets, { participant, trigger, onReissue, onAfterChange, onInviteCopied }) },
          icon("refresh", "icon-sm"), !isAssistant ? "새 입장 링크 만들기"
            : participant.revoked ? "새 문구로 다시 열기" : "새 문구로 다시 연결"));
        }
        if (!participant.revoked) {
          actionBox.append(makeTwoStepButton(isAssistant ? "연결 끊기" : "내보내기",
            isAssistant ? "한 번 더 누르면 바로 끊습니다" : "한 번 더 누르면 바로 내보냅니다",
            "btn btn-danger btn-block", async () => {
              try {
                await onRevoke(participant.participant_id);
                onAfterChange?.();
                closeSheet();
              } catch (err) {
                statusNotice.textContent = errorMessage(err);
              }
            }),
          el("p", { className: "field-hint", text: "끊으면 열쇠를 바로 못 쓰게 됩니다. 먼저 쓴 글은 남습니다." }));
        }
      }
      appendNodes(bodyBox, header, talk, toggle, scheduled ? schedule() : null, quick, statusNotice,
        el("div", { className: "ui-rows" }, profile), memo, detail, actionBox);
    },
  });
}

/** 모바일(≤768px) 참가자 목록 시트 (아래에서 올라옴) */
export function openMobileMembersSheet(
  sheets,
  { participants, trigger, onPickParticipant, onOpenAdd, onOpenInvite },
) {
  sheets.openSheet({
    title: `참가자 ${participants.filter((p) => !p.revoked).length}명`,
    trigger,
    buildBody: (bodyBox) => {
      const addBtn = onOpenAdd ? el(
        "button",
        {
          type: "button",
          className: "btn btn-primary btn-block ui-main",
          onClick: () => onOpenAdd(trigger),
        },
        icon("plus", "icon-sm"),
        "비서 부르기",
      ) : null;
      const inviteBtn = onOpenInvite ? el("button", { type: "button", className: "btn btn-block",
        onClick: () => onOpenInvite(trigger) }, icon("users", "icon-sm"), "사람 초대하기") : null;

      const list = el("div", { className: "doc-list" });
      const filter = el("select", { className: "select", "aria-label": "참가자 역할 필터" },
        ...PARTICIPANT_FILTERS.map(([value, text]) => el("option", { value, text })));
      function render() {
      clearNode(list);
      const visible = participants.filter((p) => filter.value === "all" || participantRole(p) === filter.value);
      for (const p of visible) {
        const meta = kindMeta(p);
        const st = serverParticipantStatus(p);
        const isAssistant = p.kind === "assistant" && !p.is_owner && !p.revoked && !assistantPaused(p);
        const row = el(
          onPickParticipant ? "button" : "div",
          onPickParticipant ? {
            type: "button",
            className: "member-row",
            onClick: () => onPickParticipant(p, trigger),
          } : { className: "member-row" },
          buildAvatar(p.name, meta.id, "", p),
          el(
            "div",
            { className: "member-row-info" },
            el(
              "div",
              { className: "member-row-title" },
              el("span", { text: p.displayName ?? p.name, title: p.displayName ?? p.name }),
              onPickParticipant ? el("span", { className: st.chipClass, text: p.statusLabel ?? st.chipText }) : null,
            ),
            el("span", { className: "member-row-sub", text: `${participantRoleLabel(p)} · ${meta.label}` }),
            participantNotes(p),
            onPickParticipant && isAssistant ? buildLiveScheduleNode(p, "inline", "member-schedule-line", "span") : null,
          ),
        );
        list.appendChild(row);
      }
      if (!visible.length) list.append(el("p", { className: "field-hint", text: "해당 역할의 참가자가 없습니다." }));
      }
      filter.addEventListener("change", render);
      render();
      appendNodes(bodyBox, addBtn, list, inviteBtn, participants.length > 5 ? filter : null);
    },
  });
}

/** 새 방 만들기 / 방 이름 바꾸기·삭제 시트 */
export function openRoomCreateSheet(sheets, { trigger, onCreateRoom, onLoadOptions, onOpenRoom, onOpenGift }) {
  sheets.openSheet({
    title: "새 방 만들기",
    trigger,
    buildBody: (bodyBox, closeSheet) => {
      const input = el("input", {
        id: "new-room-name",
        className: "input",
        type: "text",
        maxlength: "32",
        placeholder: "예: 내 비서들",
      });
      const errLine = el("p", { className: "composer-feedback", role: "alert", hidden: true });
      const submitBtn = el("button", { type: "submit", className: "btn btn-primary btn-block ui-main" }, "방 만들기");

      const optionHost = el("div");
      let options;
      onLoadOptions?.().then(data => {
        if (!optionHost.isConnected) return;
        options = roomTemplateFields(data);
        optionHost.replaceChildren(options.fields);
      }).catch(() => {
        optionHost.textContent = "방 구성을 불러오지 못했습니다. 빈 방을 만들 수 있습니다.";
      });
      const form = el(
        "form",
        {
          className: "doc-list",
          onSubmit: async (e) => {
            e.preventDefault();
            const err = validateNameInput(input.value);
            if (err) {
              errLine.textContent = err;
              errLine.hidden = false;
              return;
            }
            submitBtn.disabled = true;
            errLine.hidden = true;
            try {
              const created = await onCreateRoom(input.value.trim(), options?.values());
              if (!form.isConnected || !created) return;
              if (created.connections?.length) {
                const finish = el("button", { type: "button", className: "btn btn-primary",
                  onClick: () => { closeSheet(); void onOpenRoom(created.room_id); } }, "새 방 열기");
                bodyBox.replaceChildren(roomConnectionResults(created.connections, text => navigator.clipboard.writeText(text)), finish);
                finish.focus({ preventScroll: true });
              } else {
                closeSheet();
                void onOpenRoom(created.room_id, true);
              }
            } catch (ex) {
              errLine.textContent = errorMessage(ex);
              errLine.hidden = false;
              submitBtn.disabled = false;
            }
          },
        },
        el("div", { className: "field" }, el("label", { className: "field-label", for: "new-room-name", text: "방 이름" }), input,
          el("div", { className: "ui-chips" }, ["블로그 글쓰기", "가게 일", "가족 여행"].map((text) =>
            el("button", { type: "button", className: "ui-chip", onClick: () => { input.value = text; input.focus(); } }, text)))),
        foldBox("더 정하기", optionHost,
          onOpenGift ? el("button", { type: "button", className: "ui-link", onClick: onOpenGift }, "방 선물") : null),
        errLine,
        submitBtn,
      );
      bodyBox.append(el("h1", { tabindex: "-1", text: "어떤 일을 하는 방인가요?" }),
        el("p", { className: "field-hint", text: "일 하나에 방 하나가 쓰기 편합니다. 이름은 나중에 바꿀 수 있습니다." }));
      bodyBox.appendChild(form);
    },
  });
}

export function openRoomManageSheet(sheets, { room, trigger, participants = [], onSetConversation, onSetApprover, approverId, onSetAssistantAutoReply, onRenameRoom, onClearBoundary, onClearRoom, onDeleteRoom }) {
  sheets.openSheet({
    title: "방 설정",
    trigger,
    buildBody: (bodyBox, closeSheet) => {
      const input = el("input", {
        id: "edit-room-name",
        className: "input",
        type: "text",
        maxlength: "32",
        value: room.name,
      });
      const errLine = el("p", { className: "composer-feedback", role: "alert", hidden: true });
      const saveBtn = el("button", { type: "submit", className: "btn btn-primary btn-block" }, "방 이름 저장");

      const renameForm = el(
        "form",
        {
          className: "doc-list",
          onSubmit: async (e) => {
            e.preventDefault();
            const err = validateNameInput(input.value);
            if (err) {
              errLine.textContent = err;
              errLine.hidden = false;
              return;
            }
            saveBtn.disabled = true;
            try {
              await onRenameRoom(room.room_id, input.value.trim());
              closeSheet();
            } catch (ex) {
              errLine.textContent = errorMessage(ex);
              errLine.hidden = false;
              saveBtn.disabled = false;
            }
          },
        },
        el(
          "div",
          { className: "field" },
          el("label", { className: "field-label", for: "edit-room-name", text: "방 이름 변경" }),
          input,
        ),
        saveBtn,
      );

      const delBtn = makeTwoStepButton(
        "이 방 삭제하기",
        "한 번 더 누르면 방을 바로 닫고 대화를 삭제합니다",
        "btn btn-danger btn-block",
        async () => {
          try {
            await onDeleteRoom(room.room_id);
            closeSheet();
          } catch (ex) {
            errLine.textContent = errorMessage(ex);
            errLine.hidden = false;
          }
        },
      );

      let until = null;
      const progress = el("p", { className: "field-hint", role: "status", hidden: true });
      const report = text => { progress.textContent = text; progress.hidden = false; };
      const replyError = el("p", { className: "composer-feedback", role: "alert", hidden: true });
      let confirmed = room.assistant_auto_reply !== false;
      const replySwitch = el("input", {
        id: "assistant-auto-reply",
        type: "checkbox",
        role: "switch",
        checked: confirmed,
        "aria-describedby": "assistant-auto-reply-help",
        onChange: async () => {
          const hadFocus = document.activeElement === replySwitch;
          replySwitch.disabled = true;
          replyError.hidden = true;
          try {
            const { enabled, error } = await onSetAssistantAutoReply(room.room_id, replySwitch.checked);
            if (typeof enabled === "boolean") confirmed = enabled;
            if (error) {
              replyError.textContent = "비서 자동 답변 설정을 저장하지 못했습니다. " +
                (typeof enabled === "boolean" ? "서버에 저장된 값을 표시합니다." : "마지막으로 확인한 값을 표시합니다.");
              replyError.hidden = false;
            }
          } finally {
            replySwitch.checked = confirmed;
            replySwitch.disabled = false;
            if (hadFocus && replySwitch.isConnected && document.activeElement === document.body) {
              replySwitch.focus({ preventScroll: true });
            }
          }
        },
      });
      const replySettings = el("div", { className: "field" },
        el("label", { className: "assistant-auto-option" },
          el("span", { className: "field-label", text: "비서 자동 답변" }),
          replySwitch,
          el("span", { className: "assistant-auto-track", "aria-hidden": "true" }),
        ),
        el("p", { id: "assistant-auto-reply-help", className: "field-hint",
          text: "켜면 비서가 알아서 답하고, 끄면 사람이 @비서 또는 @전체로 부를 때만 답합니다." }),
        replyError,
      );
      const clearLabel = "방 유지하고 대화 비우기";
      const clearBtn = el("button", { type: "button", className: "btn btn-danger btn-block", text: clearLabel,
        onClick: async () => {
          clearBtn.disabled = true;
          errLine.hidden = true;
          try {
            if (until === null) {
              until = await onClearBoundary(room.room_id);
              if (!until) { until = null; report("비울 글이 없습니다."); return; }
              report("처음 확인한 시점까지의 글과 첨부를 나누어 삭제합니다. 중단 후에는 같은 범위로 재개합니다. 방·참가자와 이후 새 글은 남습니다. 시작하지 않으려면 창을 닫으세요.");
              clearBtn.textContent = "확인 · 기존 글과 첨부 삭제";
            } else {
              await onClearRoom(room.room_id, until, report);
              until = null;
              clearBtn.textContent = clearLabel;
            }
          } catch (ex) {
            errLine.textContent = "비우기 완료를 확인하지 못했습니다. 이 세션에서 다시 확인하면 같은 범위의 남은 글부터 처리합니다. 이미 삭제한 글은 복구되지 않습니다. " + errorMessage(ex);
            errLine.hidden = false;
          } finally { clearBtn.disabled = false; }
        },
      });
      const support = el("div", { hidden: true });
      readCommunityData().then(({ links }) => {
        const link = communityLink(SUPPORT_LINK_LABEL, links?.support);
        if (!link || !support.isConnected) return;
        link.classList.add("btn-block");
        support.replaceWith(link);
      }).catch(() => {});

      const advanced = room.conversation && onSetConversation ? conversationSettings(room.conversation, participants, async payload => {
        const settings = await onSetConversation(payload);
        confirmed = settings.mode === "ambient";
        replySwitch.checked = confirmed;
        replySettings.hidden = settings.mode === "leader";
        return settings;
      }) : null;
      replySettings.hidden = room.conversation?.mode === "leader";
      bodyBox.append(replySettings);
      if (advanced) bodyBox.append(advanced);
      if (onSetApprover) bodyBox.append(approverSettings(approverId ?? null, participants, onSetApprover));
      bodyBox.append(renameForm, support, clearBtn, progress, delBtn, el("p", { className: "field-hint",
        text: "삭제하면 참가자 접근이 바로 끊깁니다. 대화가 많은 방의 기록과 이미지는 정기 작업에서 나누어 지웁니다." }), errLine);
    },
  });
}
