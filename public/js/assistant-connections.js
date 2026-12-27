import { el } from "./dom.js";
import { errorMessage } from "./constants.js?v=2.3.0";

const providers = { chatgpt: { id: "openai", label: "OpenAI" }, gemini: { id: "gemini", label: "Google Gemini" } };
const names = { openai: "OpenAI", gemini: "Google Gemini" };

function byokFields() {
  const secret = el("input", { className: "input", type: "password", autocomplete: "new-password", maxlength: 512 });
  const cap = el("input", { className: "input", type: "number", min: 1, max: 10, value: 3 });
  const consent = el("input", { type: "checkbox" });
  const fields = el("div", { className: "doc-list" },
    el("label", { className: "field" }, el("span", { className: "field-label" }, "제공자 API 키"), secret),
    el("label", { className: "field" }, el("span", { className: "field-label" }, "하루 호출 상한 (UTC)"), cap),
    el("label", { className: "check-row" }, consent, el("span", { text: "동의한 참가자가 직접 호명한 글 본문을 제공자에게 보내며 API 계정에서 사용료가 발생할 수 있음을 확인합니다." })),
    el("p", { className: "field-hint", text: "제공자가 요금과 데이터 보관을 정합니다. API 키는 저장한 뒤 다시 표시하지 않습니다." }),
  );
  const reset = () => { secret.value = ""; consent.checked = false; };
  return { fields, reset, values: (provider) => {
    if (!consent.checked || !/^[\w.-]{12,512}$/.test(secret.value.trim()) ||
        !Number.isInteger(cap.valueAsNumber) || cap.valueAsNumber < 1 || cap.valueAsNumber > 10)
      throw new Error("API 키, 하루 상한 및 본문 전송 동의를 확인해 주세요.");
    return { api_key: secret.value.trim(), provider, daily_cap: cap.valueAsNumber, consent: "room-message-v1" };
  } };
}

export const byokConnectFields = byokFields;

export function assistantConnectionMethods(options, onChange) {
  let preset;
  let flags = options ?? {};
  const hint = el("p", { className: "field-hint" });
  const select = el("select", { className: "input", id: "assistant-connect-method", onChange: sync });
  const scope = el("select", { className: "input" }, ...[
    ["read", "읽기"], ["reply", "읽기와 답글"], ["attach", "읽기, 답글, 이미지 첨부"],
  ].map(([value, label]) => el("option", { value }, label)));
  const scopeField = el("label", { className: "field" }, el("span", { className: "field-label" }, "MCP 권한"), scope);
  scope.value = "reply";
  const model = byokFields();
  const controls = el("div", { className: "doc-list" },
    el("label", { className: "field" }, el("span", { className: "field-label" }, "비서 연결 방법"), select),
    hint, scopeField, model.fields,
  );
  function sync() {
    scopeField.hidden = select.value !== "mcp";
    model.fields.hidden = select.value !== "byok";
    if (model.fields.hidden) model.reset();
    hint.textContent = select.value === "mcp" ? "로컬 stdio를 지원하는 MCP 클라이언트에서 우편함 어댑터를 실행하세요." :
      select.value === "byok" ? names[providers[preset.ai_type].id] + " 계정의 키로 답변받습니다." :
      "연결할 도구에 외부 HTTP 읽기와 답글 쓰기 기능이 필요합니다.";
    onChange();
  }
  const choose = (next, refreshed = flags, prefer = null) => {
    preset = next;
    flags = refreshed ?? {};
    controls.hidden = next.kind !== "assistant";
    select.disabled = next.manualRelayOnly || controls.hidden;
    select.replaceChildren(el("option", { value: "guide" }, "HTTP 연결 문구"));
    if (!select.disabled && flags.mcp_version) select.append(el("option", { value: "mcp" }, "MCP 1.0.0"));
    if (!select.disabled && flags.byok_available && providers[next.ai_type]) select.append(el("option", { value: "byok" }, "내 API 키로 답변"));
    model.reset();
    scope.value = "reply";
    if (prefer && [...select.options].some((option) => option.value === prefer)) select.value = prefer;
    sync();
  };
  return { controls, choose, reset: model.reset, method: () => select.value || "guide",
    values: () => select.value === "mcp" ? { agent_scope: scope.value } :
      select.value === "byok" ? { byok: model.values(providers[preset.ai_type].id) } : {},
  };
}

export function showMcpConnection(body, response, close, nextLabel = "완료") {
  const raw = JSON.stringify({ mcpServers: { mailbox: { command: "node",
    args: ["/path/to/arsen-mailbox/scripts/mailbox-mcp.mjs"],
    env: { MAILBOX_ORIGIN: window.location.origin, MAILBOX_ROOM: response.room_id, MAILBOX_AGENT_KEY: response.key },
  } } }, null, 2);
  const output = el("textarea", { className: "input", readonly: true, rows: 7, "aria-label": "MCP 연결 설정" });
  output.value = raw;
  const status = el("p", { className: "field-hint", role: "status" });
  body.replaceChildren(...[el("p", { className: "field-hint", text: "Node 22 이상에서 기존 우편함 어댑터의 절대 경로를 입력하세요. 이 열쇠는 이 방에만 유효합니다." }),
    response.assistant_enabled === 0 ? el("p", { className: "field-hint", text: "비서를 ON으로 켜면 열쇠를 사용할 수 있습니다." }) : null,
    output,
    el("button", { type: "button", className: "btn btn-primary", onClick: async () => {
      try { await navigator.clipboard.writeText(output.value); status.textContent = "MCP 연결 설정을 복사했습니다."; }
      catch { output.select(); status.textContent = "선택한 설정을 복사해 주세요."; }
    } }, "MCP 설정 복사"),
    status,
    el("button", { type: "button", className: "btn", onClick: close }, nextLabel)].filter(Boolean));
  output.focus({ preventScroll: true });
  return () => { output.value = ""; };
}

const connectionStatus = {
  pending: "확인 대기 · 비서가 이 방을 읽은 기록이 없습니다. 설정과 확인 주기를 확인해 주세요.",
  read: "읽기 확인 · 최근 글에서 비서가 보낸 답글을 확인하지 못했습니다.",
  round_trip: "자동 왕복 확인 · 비서가 방에서 받은 글에 직접 답했습니다.",
  read_only_pending: "읽기 전용 · 비서가 읽은 기록을 기다리고 있습니다.",
  read_only: "읽기 전용 · 읽기를 확인했습니다. 이 열쇠에는 답글 권한이 없습니다.",
  byok_ready: "API 설정됨 · 비서를 호명하고 해당 글에 전송 동의하면 답변을 요청합니다.",
  byok_off: "API 연결 확인 실패 · 이 서비스에서 제공자 키 연결이 꺼져 있습니다.",
  off: "연결 확인 실패 · 이 방의 비서 접근이 꺼져 있습니다.",
  revoked: "연결 확인 실패 · 이 비서의 열쇠가 폐기되었습니다.",
};

export function assistantConnectionCheck(load, openComposer) {
  const status = el("p", { className: "field-hint", role: "status", "aria-live": "polite" });
  const button = el("button", { type: "button", className: "btn btn-primary", onClick: check }, "연결 확인");
  async function check() {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = "서버에서 연결을 확인하는 중입니다.";
    try {
      const result = await load();
      status.textContent = connectionStatus[result.status] ?? "연결 상태를 확인하지 못했습니다.";
    } catch (error) {
      status.textContent = error?.code ? errorMessage(error) : "서버에 연결하지 못했습니다. 다시 확인해 주세요.";
    } finally {
      button.disabled = false;
    }
  }
  return { check, button, element: el("section", { className: "field" },
    el("h3", { className: "field-label", text: "연결 확인" }),
    el("p", { className: "field-hint", text: "방에서 비서를 호명한 글을 보낸 뒤, 비서가 읽고 답하면 여기서 확인할 수 있습니다." }),
    el("div", { className: "action-row" }, button, openComposer ?
      el("button", { type: "button", className: "btn", onClick: openComposer }, "확인 글 쓰기") : null),
    status,
  ) };
}

export function manageByok(provider, update, disconnect, changed, close) {
  const model = byokFields();
  const status = el("p", { className: "field-hint", role: "status" });
  const save = el("button", { className: "btn", type: "submit" }, "제공자 키 교체");
  const remove = el("button", { className: "btn", type: "button", onClick: async () => {
    if (!window.confirm("이 비서에서 제공자 키를 삭제하시겠습니까?")) return;
    remove.disabled = true;
    try {
      await disconnect();
      close();
      changed();
    } catch (error) {
      status.textContent = errorMessage(error);
      remove.disabled = false;
    }
  } }, "API 연결 끊기");
  return el("details", { className: "field" }, el("summary", {}, names[provider] + " API 연결"),
    el("form", { className: "doc-list", onSubmit: async (e) => {
      e.preventDefault();
      save.disabled = true;
      try {
        await update(model.values(provider));
        model.reset();
        status.textContent = "새 API 키를 저장했습니다.";
      } catch (error) { status.textContent = error?.code ? errorMessage(error) : error.message; }
      finally { save.disabled = false; }
    } }, model.fields, save),
    remove, status);
}

export function byokSendConsent() {
  const permission = el("input", { type: "checkbox" });
  const name = el("span");
  const field = el("label", { className: "field-hint", hidden: true }, permission, " ", name);
  let shown = "", selected = [];
  const reset = () => { permission.checked = false; };
  return { field, reset, providers: () => !field.hidden && permission.checked ? selected : null, refresh: (providers, text, hasImage) => {
    const next = !hasImage && text.trimStart().startsWith("@") && providers?.length ?
      providers.map(provider => names[provider]).join(" 또는 ") : "";
    if (next !== shown) reset();
    shown = next;
    selected = next ? providers : [];
    field.hidden = !next;
    name.textContent = next ? "이번 글 본문을 " + next + "로 보내 답변 받기" : "";
  } };
}
