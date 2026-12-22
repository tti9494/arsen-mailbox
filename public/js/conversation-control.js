import { el } from "./dom.js";
import { errorMessage } from "./constants.js?v=2.3.0";

export function conversationSettings(initial, participants, save) {
  let confirmed = initial;
  const mode = el("select", { className: "input", id: "conversation-mode" },
    ...[["ambient", "모두 보기"], ["mentioned", "호명한 비서만 답변"], ["leader", "팀장에게 먼저 전달"]]
      .map(([value, label]) => el("option", { value }, label)));
  const leader = el("select", { className: "input", id: "conversation-leader" }, el("option", { value: "" }, "팀장 선택"));
  const choices = participants.filter(p => p.kind === "assistant" && !p.revoked &&
    (p.assistant_enabled ?? true) && !p.agent_scope && !p.byok && p.ai_type !== "hark");
  for (const p of choices) leader.append(el("option", { value: p.participant_id }, p.name));
  if (initial.leader_participant_id && !choices.some(p => p.participant_id === initial.leader_participant_id))
    leader.append(el("option", { value: initial.leader_participant_id, disabled: true }, "선택한 팀장 · 현재 사용 불가"));
  const leaderField = el("label", { className: "field" }, el("span", { className: "field-label" }, "팀장 비서"), leader);
  const chain = el("input", { type: "checkbox" });
  const status = el("p", { className: "field-hint", role: "status" });
  const sync = () => {
    leaderField.hidden = mode.value !== "leader";
    leader.disabled = leaderField.hidden;
    submit.disabled = mode.value === "leader" && !choices.some(p => p.participant_id === leader.value);
  };
  const submit = el("button", { type: "submit", className: "btn btn-secondary" }, "호출 규칙 저장");
  mode.value = initial.mode;
  leader.value = initial.leader_participant_id ?? "";
  chain.checked = initial.chain;
  mode.addEventListener("change", sync);
  leader.addEventListener("change", sync);
  sync();
  const form = el("form", { className: "doc-list", onSubmit: async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      confirmed = await save({ mode: mode.value, leader_participant_id: mode.value === "leader" ? leader.value : null,
        chain: chain.checked, revision: confirmed.revision });
      status.textContent = "호출 규칙을 저장했습니다.";
    } catch (err) {
      status.textContent = err?.code === "policy_changed" ? "다른 곳에서 규칙을 바꿨습니다. 창을 다시 열어 주세요." : errorMessage(err);
    } finally {
      sync();
      if (form.isConnected && document.activeElement === document.body && !submit.disabled)
        submit.focus({ preventScroll: true });
    }
  } },
    el("label", { className: "field" }, el("span", { className: "field-label" }, "비서 호출 방식"), mode),
    leaderField,
    el("label", {}, chain, " 비서끼리 이어 부르기"),
    el("p", { className: "field-hint", text: "켜면 질문 하나당 비서마다 2회, 전체 8회까지 이어 부를 수 있습니다. 끄면 팀장만 한 번 연결할 수 있습니다." }),
    submit, status,
  );
  return el("details", { className: "field" }, el("summary", {}, "팀장과 이어 부르기"), form);
}

export function contextBadge() {
  return el("span", { className: "chip", title: "우편함은 방마다 데이터를 격리합니다. 외부 비서 앱의 개인 기억은 그 앱에서 관리됩니다." }, "방별 맥락");
}
