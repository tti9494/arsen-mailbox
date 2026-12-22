import { el } from "./dom.js";

export function roomTemplateFields(options) {
  const select = el("select", { className: "input", id: "room-purpose" }, el("option", { value: "" }, "빈 방"));
  const preview = el("p", { className: "field-hint", role: "status" });
  const templates = options?.templates ?? [];
  for (const template of templates) select.append(el("option", { value: template.id }, template.label));
  select.addEventListener("change", () => {
    const template = templates.find(item => item.id === select.value);
    preview.textContent = template ? template.memo + " · " + template.roles.join(" / ") : "";
  });
  const fields = el("div", { className: "doc-list" },
    el("div", { className: "field" }, el("label", { for: select.id, className: "field-label" }, "방 목적"), select, preview),
  );
  const choices = (options?.candidates ?? []).map(candidate => {
    const box = el("input", { type: "checkbox", value: candidate.participant_id });
    return { candidate, box, label: el("label", {}, box,
      " " + candidate.name + " · " + candidate.room_name + (candidate.assistant_enabled ? "" : " · 꺼짐")) };
  });
  if (choices.length) {
    const status = el("p", { role: "status", className: "field-hint" });
    const limit = options.max_clones;
    const update = () => {
      const count = choices.filter(({ box }) => box.checked).length;
      for (const { box } of choices) box.disabled = !box.checked && count >= limit;
      status.textContent = count + " / " + limit + "명 선택";
    };
    const group = el("details", { className: "field" },
      el("summary", {}, "다른 방의 비서 설정 불러오기"),
      el("p", { className: "field-hint", text: "새 방에서 사용할 연결은 방을 만든 뒤 발급합니다." }), status,
    );
    const list = el("div", { className: "doc-list" });
    for (const { box, label } of choices) {
      box.addEventListener("change", update);
      list.append(label);
    }
    group.append(list);
    fields.append(group);
    update();
  }
  return { fields, values: () => ({
    ...(select.value ? { template_id: select.value } : {}),
    clone_assistants: choices.filter(({ box }) => box.checked).map(({ box }) => box.value),
  }) };
}

export function roomConnectionResults(connections, copyText) {
  const status = el("p", { role: "status", className: "field-hint" });
  const available = connections.filter(item => !item.manual && item.connection_text);
  const copy = async (items) => {
    try {
      await copyText(items.map(item => item.connection_text).join("\n\n"));
      status.textContent = "연결 문구를 복사했습니다.";
    } catch {
      status.textContent = "복사하지 못했습니다.";
    }
  };
  const fields = el("div", { className: "doc-list" });
  for (const item of connections) {
    fields.append(el("div", { className: "field" }, el("strong", {}, item.name + (item.assistant_enabled ? "" : " · 꺼짐")),
      item.manual ? el("p", { className: "field-hint", text: "이 비서의 우편함 자동 연결은 지원되지 않습니다." }) :
        el("button", { type: "button", className: "btn btn-secondary", onClick: () => copy([item]) }, "이 비서 연결 문구 복사")));
  }
  if (available.length > 1) fields.append(el("button", { type: "button", className: "btn btn-secondary",
    onClick: () => copy(available) }, "연결 문구 모두 복사"));
  fields.append(status);
  return fields;
}
