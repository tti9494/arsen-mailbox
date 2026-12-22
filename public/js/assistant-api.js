// 내 API 키로 답하는 비서: 제공자 연결, 방의 비서, 바깥에서 부르는 열쇠, 오늘 사용량.
// 제공자 키와 API 열쇠는 저장한 뒤 다시 표시하지 않습니다. 발급 직후 한 번만 화면에 둡니다.
import { el } from "./dom.js?v=2.3.0";

const failures = {
  provider_taken: "이 제공자는 이미 연결돼 있습니다. 키를 바꾸려면 연결을 지우고 다시 넣어 주세요.",
  slug_taken: "이 방에서 이미 쓰는 영문 이름입니다.",
  quota: "더 만들 수 없습니다. 쓰지 않는 것을 지운 뒤 다시 시도해 주세요.",
  invalid: "입력한 값을 확인해 주세요.",
  not_found: "대상을 찾지 못했습니다. 창을 다시 열어 주세요.",
  rate_limited: "요청이 잦습니다. 잠시 뒤 다시 시도해 주세요.",
  body_unavailable: "지금은 저장할 수 없습니다. 잠시 뒤 다시 시도해 주세요.",
};
const explain = (error) => failures[error?.code] ?? "처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.";
const count = (value) => Number(value).toLocaleString("ko-KR");
const clock = (seconds) => new Date(seconds * 1000).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
const tierLabel = { free: "무료", paid: "유료" };

function field(label, control, hint) {
  return el("label", { className: "field" }, el("span", { className: "field-label", text: label }), control,
    hint ? el("span", { className: "field-hint", text: hint }) : null);
}

function meter(used, limit, unit) {
  const ratio = limit > 0 ? Math.min(1, used / limit) : 0;
  const bar = el("progress", { className: "ai-meter-bar", max: 100, value: Math.round(ratio * 100),
    "aria-label": `오늘 ${count(used)} / ${count(limit)}${unit}` });
  return el("div", { className: "ai-meter" + (ratio >= 0.8 ? " ai-meter-high" : "") },
    el("span", { className: "field-hint", text: `오늘 ${count(used)} / ${count(limit)}${unit}` }), bar);
}

export function assistantSteps(lines) {
  return el("ol", { className: "ai-steps" }, lines.map((line) => el("li", {}, el("span", { text: line }))));
}

export function mountAssistantApi(root, { roomId, roomName, request }) {
  const roomPath = `/api/rooms/${encodeURIComponent(roomId)}/ai`;
  const status = el("p", { className: "field-hint", role: "status", "aria-live": "polite", text: "불러오는 중입니다." });
  const body = el("div", { className: "ai-api doc-list" });
  root.replaceChildren(status, body);
  // 발급한 열쇠 카드는 목록을 다시 그려도 그대로 둡니다.
  const issued = el("div", { className: "doc-list" });
  let secretView = null;
  let space = null, room = null;

  const alive = () => root.isConnected;
  const say = (text) => { if (alive()) status.textContent = text; };

  async function run(button, work, done) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      await work();
      if (done) say(done);
      await load();
    } catch (error) {
      say(error?.code ? explain(error) : error?.message || explain());
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  }

  async function load() {
    const [nextSpace, nextRoom] = await Promise.all([request("/api/me/ai"), request(roomPath)]);
    if (!alive()) return;
    space = nextSpace;
    room = nextRoom;
    if (!space.enabled || !room.enabled) {
      body.replaceChildren();
      say("이 공간에서는 아직 사용할 수 없습니다.");
      return;
    }
    if (status.textContent === "불러오는 중입니다.") say("");
    body.replaceChildren(connections(), assistants(), keys(), scope());
  }

  // ---- 1. 내 AI 연결 ------------------------------------------------------------------------------
  function connections() {
    const provider = el("select", { className: "select" },
      space.providers.map((p) => el("option", { value: p.id }, p.label)));
    const tier = el("select", { className: "select" });
    const model = el("input", { className: "input", maxlength: 80, autocomplete: "off", spellcheck: "false" });
    const secret = el("input", { className: "input", type: "password", autocomplete: "new-password", maxlength: 512 });
    const cap = el("input", { className: "input", type: "number", inputmode: "numeric",
      min: space.limits.token_cap_min, max: space.limits.token_cap_max, step: 1000 });
    const consent = el("input", { type: "checkbox" });
    const keyPage = el("a", { className: "field-hint", target: "_blank", rel: "noopener noreferrer", text: "키 발급 페이지 열기" });
    const review = el("p", { className: "banner banner-warn", hidden: true,
      text: "이 제공자의 무료 등급은 검토자가 내용을 볼 수 있습니다. 방마다 따로 켜야 쓰이고, 민감한 내용은 보내지 마세요." });
    const taken = new Set(space.connections.map((c) => c.provider));
    const save = el("button", { type: "submit", className: "btn btn-primary" }, "연결 저장");
    function sync() {
      const chosen = space.providers.find((p) => p.id === provider.value);
      const kept = tier.value;
      tier.replaceChildren(...chosen.tiers.map((t) => el("option", { value: t }, tierLabel[t])));
      if (chosen.tiers.includes(kept)) tier.value = kept;
      model.value = chosen.default_model;
      keyPage.href = chosen.key_page;
      cap.value = tier.value === "paid" ? "" : space.limits.token_cap_free;
      cap.required = tier.value === "paid";
      review.hidden = !(chosen.free_review && tier.value === "free");
      save.disabled = taken.has(chosen.id);
      save.textContent = taken.has(chosen.id) ? "이미 연결됨" : "연결 저장";
    }
    provider.addEventListener("change", sync);
    tier.addEventListener("change", () => {
      const chosen = space.providers.find((p) => p.id === provider.value);
      cap.value = tier.value === "paid" ? "" : space.limits.token_cap_free;
      cap.required = tier.value === "paid";
      review.hidden = !(chosen.free_review && tier.value === "free");
    });
    sync();
    const form = el("form", { className: "doc-list", onSubmit: (event) => {
      event.preventDefault();
      const key = secret.value.trim();
      if (!consent.checked || !/^[\w.-]{12,512}$/.test(key) || !Number.isInteger(cap.valueAsNumber)) {
        say("키, 하루 토큰 상한, 전송 동의를 확인해 주세요.");
        return;
      }
      void run(save, async () => {
        await request("/api/me/ai/connections", "POST", { provider: provider.value, tier: tier.value, model: model.value.trim(),
          api_key: key, daily_token_cap: cap.valueAsNumber, consent: "provider-egress-v1" });
        secret.value = "";
      }, "연결을 저장했습니다.");
    } },
      field("제공자", provider), field("요금 구분", tier), field("모델", model), field("제공자 API 키", secret), keyPage, review,
      field("하루 토큰 상한", cap, "유료 키는 상한을 직접 정해야 저장됩니다. 금액 상한은 제공자 화면에서도 걸어 두세요."),
      el("label", { className: "check-row ai-check" }, consent, el("span", { text: "이 방들에서 API로 받은 글을 이 제공자에게 보내고, 사용료가 생길 수 있음을 확인합니다." })),
      save);
    const rows = space.connections.map((c) => {
      const info = space.providers.find((p) => p.id === c.provider);
      const remove = el("button", { type: "button", className: "btn", onClick: () => {
        if (!window.confirm(`${info?.label ?? c.provider} 연결을 지울까요? 저장된 키도 함께 지워집니다.`)) return;
        void run(remove, () => request("/api/me/ai/connections/" + c.id, "DELETE"), "연결을 지웠습니다.");
      } }, "지우기");
      return el("li", { className: "ai-row" },
        el("div", { className: "ai-row-main" },
          el("span", { className: "ai-row-title", text: `${info?.label ?? c.provider} · ${tierLabel[c.tier]}` }),
          el("span", { className: "field-hint ai-break", text: `${c.model} · 키 끝 ${c.key_hint}` }),
          meter(c.tokens_today, c.daily_token_cap, " 토큰"),
          c.needs_check ? el("span", { className: "field-hint", text: "제공자가 키나 모델을 거절해 쉬고 있습니다. 연결을 지우고 다시 넣어 주세요." }) : null,
          el("div", { className: "action-row" },
            c.cooldown_until ? el("span", { className: "chip", text: `${clock(c.cooldown_until)}까지 쉼` }) : null,
            c.needs_check ? el("span", { className: "chip chip-danger", text: "키·모델 점검 필요" }) : null,
            c.alert ? el("span", { className: "chip chip-danger", text: `상한 ${space.limits.alert_percent}% 넘음` }) : null)),
        remove);
    });
    return el("section", { className: "field" },
      el("h3", { className: "field-label", text: "1. 내 AI 연결" }),
      el("p", { className: "field-hint", text: "공간의 모든 방이 함께 씁니다. 제공자마다 연결은 하나만 넣을 수 있습니다." }),
      rows.length ? el("ul", { className: "ai-list" }, rows) : el("p", { className: "field-hint", text: "아직 연결이 없습니다. 연결을 넣어야 비서가 답합니다." }),
      el("details", { className: "field", open: !rows.length }, el("summary", {}, "연결 넣기"), form));
  }

  // ---- 2. 이 방의 비서 -----------------------------------------------------------------------------
  function assistants() {
    const name = el("input", { className: "input", maxlength: 32, autocomplete: "off" });
    const slug = el("input", { className: "input", maxlength: 32, autocomplete: "off", spellcheck: "false", placeholder: "meeting-notes" });
    const role = el("textarea", { className: "textarea", rows: 4, maxlength: 2000 });
    const cap = el("input", { className: "input", type: "number", inputmode: "numeric", min: 1, max: 500, value: 30 });
    const create = el("button", { type: "submit", className: "btn btn-primary" }, "비서 만들기");
    const form = el("form", { className: "doc-list", onSubmit: (event) => {
      event.preventDefault();
      if (!name.value.trim() || !/^[a-z][a-z0-9-]{1,31}$/.test(slug.value) || !role.value.trim() || !Number.isInteger(cap.valueAsNumber)) {
        say("이름, 영문 이름(소문자·숫자·-), 역할 지시문을 확인해 주세요.");
        return;
      }
      void run(create, () => request(roomPath + "/assistants", "POST",
        { name: name.value.trim(), slug: slug.value, role_prompt: role.value.trim(), daily_cap: cap.valueAsNumber }), "비서를 만들었습니다.");
    } },
      field("이름", name), field("영문 이름", slug, "바깥에서 부를 때 모델 이름으로 씁니다. 소문자로 시작하고 소문자·숫자·-만 씁니다."),
      field("역할 지시문", role, "비서가 맡을 일을 적습니다. 비밀번호나 키는 넣지 마세요."),
      field("하루 호출 상한", cap), create);
    const rows = room.assistants.map((a) => {
      const toggle = el("button", { type: "button", className: "btn", "aria-pressed": String(a.enabled), onClick: () =>
        void run(toggle, () => request(roomPath + "/assistants/" + a.id, "PATCH", { enabled: !a.enabled }), a.enabled ? "비서를 껐습니다." : "비서를 켰습니다."),
      }, a.enabled ? "켜짐" : "꺼짐");
      const remove = el("button", { type: "button", className: "btn", onClick: () => {
        if (!window.confirm(`${a.name} 비서를 지울까요? 이 비서 전용 열쇠도 함께 지워집니다.`)) return;
        void run(remove, () => request(roomPath + "/assistants/" + a.id, "DELETE"), "비서를 지웠습니다.");
      } }, "지우기");
      return el("li", { className: "ai-row" },
        el("div", { className: "ai-row-main" },
          el("span", { className: "ai-row-title", text: a.name }),
          el("span", { className: "field-hint ai-break", text: a.slug }),
          meter(a.calls_today, a.daily_cap, "회")),
        el("div", { className: "action-row" }, toggle, remove));
    });
    return el("section", { className: "field" },
      el("h3", { className: "field-label", text: `2. 이 방의 비서 (${roomName})` }),
      rows.length ? el("ul", { className: "ai-list" }, rows) : el("p", { className: "field-hint", text: "아직 비서가 없습니다." }),
      el("details", { className: "field", open: !rows.length }, el("summary", {}, "비서 만들기"), form));
  }

  // ---- 3. 바깥에서 부르기 ---------------------------------------------------------------------------
  function keys() {
    const label = el("input", { className: "input", maxlength: 40, autocomplete: "off", placeholder: "예: 내 노트북" });
    const issue = el("button", { type: "submit", className: "btn btn-primary", disabled: !room.assistants.length }, "열쇠 발급");
    const form = el("form", { className: "doc-list", onSubmit: async (event) => {
      event.preventDefault();
      if (issue.disabled) return;
      issue.disabled = true;
      try {
        const made = await request(roomPath + "/keys", "POST", label.value.trim() ? { label: label.value.trim() } : {});
        if (!alive()) return;
        label.value = "";
        showKey(issued, made);
        say("열쇠를 발급했습니다. 아래 설정값을 지금 복사해 두세요.");
      } catch (error) {
        say(explain(error));
      } finally {
        if (issue.isConnected) issue.disabled = false;
      }
    } }, field("열쇠 이름 (선택)", label), issue);
    const rows = room.keys.map((k) => {
      const revoke = el("button", { type: "button", className: "btn", onClick: () => {
        if (!window.confirm("이 열쇠를 폐기할까요? 이 열쇠를 쓰는 프로그램은 바로 막힙니다.")) return;
        void run(revoke, () => request(roomPath + "/keys/" + k.id, "DELETE"), "열쇠를 폐기했습니다.");
      } }, "폐기");
      return el("li", { className: "ai-row" },
        el("div", { className: "ai-row-main" },
          el("span", { className: "ai-row-title", text: k.label || "이름 없는 열쇠" }),
          el("span", { className: "field-hint", text: `열쇠 끝 ${k.key_hint}` }),
          meter(k.requests_today, room.limits.key_day, "회")),
        revoke);
    });
    return el("section", { className: "field" },
      el("h3", { className: "field-label", text: "3. 바깥에서 부르기" }),
      el("p", { className: "field-hint", text: "OpenAI 호환 방식을 쓰는 프로그램에 주소·열쇠·모델 이름을 넣으면 이 방의 비서가 답합니다. 대화는 방에 남지 않습니다." }),
      rows.length ? el("ul", { className: "ai-list" }, rows) : null,
      room.assistants.length ? null : el("p", { className: "field-hint", text: "비서를 먼저 만들어 주세요." }),
      form, issued);
  }

  function showKey(box, made) {
    secretView?.();
    const names = room.assistants.filter((a) => a.enabled).map((a) => a.slug);
    const settings = [["주소", made.base_url], ["열쇠", made.key], ["모델 이름", names.join(", ") || "(비서를 켜 주세요)"]];
    const table = el("dl", { className: "ai-config" }, settings.flatMap(([term, value]) =>
      [el("dt", { text: term }), el("dd", { className: "ai-break", text: value })]));
    const sample = el("textarea", { className: "textarea ai-sample", readonly: true, rows: 5, "aria-label": "호출 예시" });
    sample.value = `curl ${made.base_url}/chat/completions \\\n  -H "Authorization: Bearer ${made.key}" \\\n  -H "Content-Type: application/json" \\\n` +
      `  -d '{"model":"${names[0] ?? "비서-영문-이름"}","messages":[{"role":"user","content":"안녕하세요"}]}'`;
    const note = el("p", { className: "field-hint", role: "status" });
    const copy = async (text, done) => {
      try { await navigator.clipboard.writeText(text); note.textContent = done; }
      catch { sample.focus(); sample.select(); note.textContent = "선택한 내용을 직접 복사해 주세요."; }
    };
    let plain = `주소: ${made.base_url}\n열쇠: ${made.key}\n모델 이름: ${names.join(", ")}`;
    let secret = made.key;
    box.replaceChildren(
      el("p", { className: "banner banner-warn", text: "이 창을 닫으면 열쇠를 다시 볼 수 없어요. 잃어버리면 폐기하고 새로 발급하세요." }),
      table,
      el("div", { className: "action-row" },
        el("button", { type: "button", className: "btn btn-primary", onClick: () => copy(plain, "설정값을 복사했습니다.") }, "설정값 복사"),
        el("button", { type: "button", className: "btn", onClick: () => copy(secret, "열쇠를 복사했습니다.") }, "열쇠만 복사")),
      el("p", { className: "field-hint", text: "열쇠는 Authorization 헤더로만 보냅니다. 주소 뒤에 붙이면 거절됩니다." }),
      sample, note);
    secretView = () => {
      plain = secret = "";
      sample.value = "";
      box.replaceChildren();
      secretView = null;
    };
  }

  // ---- 4. 이 방의 사용 범위 --------------------------------------------------------------------------
  function scope() {
    const free = el("input", { type: "checkbox" });
    const paid = el("input", { type: "checkbox" });
    free.checked = room.settings.free_review_consent;
    paid.checked = room.settings.allow_paid;
    const control = el("select", { className: "select" }, el("option", { value: "" }, "정하지 않음"),
      space.connections.map((c) => el("option", { value: c.id },
        `${space.providers.find((p) => p.id === c.provider)?.label ?? c.provider} · ${c.model}`)));
    control.value = room.settings.control_connection_id ?? "";
    const order = space.connections
      .filter((c) => !c.needs_check)
      .filter((c) => c.tier === "free" ? !space.providers.find((p) => p.id === c.provider)?.free_review || free.checked : paid.checked)
      .sort((a, b) => (a.tier === "paid") - (b.tier === "paid") ||
        space.providers.findIndex((p) => p.id === a.provider) - space.providers.findIndex((p) => p.id === b.provider))
      .map((c) => `${space.providers.find((p) => p.id === c.provider)?.label ?? c.provider}(${tierLabel[c.tier]})`);
    const change = (input, body, done) => input.addEventListener("change", () => {
      input.disabled = true;
      request(roomPath, "PATCH", body()).then(() => { say(done); return load(); })
        .catch((error) => { say(explain(error)); if (input.isConnected) input.disabled = false; });
    });
    change(free, () => ({ free_review_consent: free.checked }), "이 방의 사용 범위를 저장했습니다.");
    change(paid, () => ({ allow_paid: paid.checked }), "이 방의 사용 범위를 저장했습니다.");
    change(control, () => ({ control_connection_id: control.value || null }), "관제 모델을 저장했습니다.");
    return el("section", { className: "field" },
      el("h3", { className: "field-label", text: "4. 이 방의 사용 범위" }),
      el("p", { className: "field-hint", text: order.length ? `지금 순서: ${order.join(" → ")}. 한도에 닿으면 다음으로 넘어갑니다.` : "지금 이 방에서 쓸 수 있는 연결이 없습니다." }),
      el("label", { className: "check-row ai-check" }, free, el("span", { text: "검토자가 볼 수 있는 무료 등급도 사용 (민감한 내용은 보내지 않기)" })),
      el("label", { className: "check-row ai-check" }, paid, el("span", { text: "무료가 막히면 유료 키 사용 (연결에 정한 하루 상한까지)" })),
      field("관제 모델", control, "여러 비서에게 일을 나누는 기능이 열리면 쓰입니다. 지금은 저장만 됩니다."));
  }

  load().catch((error) => say(error?.code ? explain(error) : "불러오지 못했습니다. 창을 다시 열어 주세요."));
  return () => { secretView?.(); };
}
