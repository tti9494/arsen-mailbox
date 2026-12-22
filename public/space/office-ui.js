// Controls laid over the full-screen office: where to look, the activity log, and one assistant's settings.
import { describeAssistantSchedule, el } from "../js/dom.js?v=2.3.0";
import { kindMeta } from "../js/constants.js?v=2.3.0";
import { stateLabels } from "./office-feed.js";
import { portraitFor } from "./layout.js";

const areas = [["map", "전체"], ["west", "서쪽 작업실"], ["meeting", "대회의실"], ["work", "동쪽 작업실"], ["command", "지휘실"], ["cafe", "커피바·라운지"]];
const order = ["working", "approval", "called", "failed", "done", "waiting", "off", "unknown"];
// The room's call rule, in the words of the room settings sheet (js/conversation-control.js). It is one rule for the
// whole room, shown as such, and not a setting of the assistant whose card it appears on.
const calling = { ambient: "모두 보기", mentioned: "호명한 비서만 답변", leader: "팀장에게 먼저 전달" };
const unseen = "미관측";
const clock = at => { const d = new Date(at); return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, "0")).join(":"); };

export function createOfficeUi(stage, actions) {
  const compactScreen = matchMedia("(max-width:899px), (max-height:519px)");
  const compact = () => actions.touch && compactScreen.matches;
  const tool = (text, click, label) => el("button", { type: "button", className: "live-btn", text, onClick: click, "aria-label": label });
  const canvas = el("canvas", { className: "live-canvas", "aria-label": "전체 화면 3D 오피스. 끌어서 시점을 돌리고 비서를 눌러 설정을 엽니다." });
  const layer = el("div", { className: "live-layer" });
  const name = el("strong", { className: "live-name" }), tally = el("span", { className: "live-tally", role: "status" });
  const zonePick=el("select",{className:"live-btn","aria-label":"구역으로 이동"},
    el("option",{value:"",text:"구역 선택",disabled:true,selected:true}),
    ...areas.map(([id,text])=>el("option",{value:id,text})));
  zonePick.addEventListener("change",()=>{
    const zone=zonePick.value;
    if(!zone)return;
    // This is a navigation command, not a persisted selection. The same area can be picked again.
    actions.onZone(zone);
    zonePick.value="";
  });
  const zoneBar = el("label", { className: "live-zones" }, el("span",{text:"구역 이동"}),zonePick);
  const followButton = tool("따라가기", () => actions.onFollow(), "선택한 비서 따라가기");
  // 캐릭터 이름표 보이기/숨기기. 기기에 기억하고(room-gait와 같은 저장 키), 2D 지도의 이름도 같은 설정을 따른다.
  const namesShown = () => document.documentElement.dataset.spaceNames !== "off";
  const namesButton = el("button", { type: "button", className: "live-btn live-names", text: "이름표", "aria-label": "캐릭터 이름표 보이기",
    "aria-pressed": String(namesShown()), onClick: () => {
      const on = !namesShown();
      document.documentElement.dataset.spaceNames = on ? "on" : "off";
      try { localStorage.setItem("arsen.space.names", on ? "on" : "off"); } catch {}
      namesButton.setAttribute("aria-pressed", String(on));
    } });
  const logButton = tool("로그", () => { logOpen = !logOpen; if (logOpen && compact()) open = false; arrange(); }, "활동 로그 접기와 펴기");
  const closeButton = el("button", { type: "button", className: "live-btn live-exit",
    text: compact() ? "닫기" : "전체화면 닫기", onClick: actions.onClose, "aria-label": "전체화면 닫기" });
  const toolsPanel=el("div",{id:"live-view-settings",className:"live-view-settings",hidden:true},
    followButton,namesButton,tool("공간 테마",actions.onTheme),logButton);
  const viewSettings=tool("보기 설정",()=>{
    toolsPanel.hidden=!toolsPanel.hidden;
    viewSettings.setAttribute("aria-expanded",String(!toolsPanel.hidden));
    arrange();
  });
  viewSettings.setAttribute("aria-controls",toolsPanel.id);
  viewSettings.setAttribute("aria-expanded","false");
  const hud = el("header", { className: "live-hud" }, name, zoneBar, tally,
    el("div", { className: "live-actions" },
      el("div", { className: "live-tools" }, actions.mascotControl,viewSettings),
      closeButton),toolsPanel);

  const logList = el("ol", { className: "live-log-list" });
  const logEmpty = el("p", { className: "live-empty", text: "아직 기록된 활동이 없습니다." });
  const log = el("aside", { className: "live-log", "aria-label": "실시간 활동 로그" },
    el("h3", null, "활동 로그", el("span", { className: "live-beat", text: "실시간" })), logList, logEmpty);

  const face = el("span", { className: "plan-avatar live-face", "aria-hidden": "true" });
  const who = el("strong"), where = el("small"), chip = el("span", { className: "live-chip" });
  const access = el("button", { type: "button", className: "live-switch", role: "switch", onClick: () => actions.onToggle() });
  const model = el("select", { "aria-label": "비서 실행 모델" });
  const way = el("div", { className: "live-seg", role: "group", "aria-label": "비서 실행 방식" });
  const save = el("button", { type: "button", className: "live-btn live-primary", text: "설정 저장",
    onClick: () => actions.onSave(form.model, form.mode) });
  const tick = el("button", { type: "button", className: "live-btn", text: "시험 시계 +5분", onClick: () => actions.onTick() });
  const notice = el("p", { className: "live-note", role: "status" });
  const detail = el("p", { className: "live-detail" });
  const recent = el("ol", { className: "live-recent" });
  const accessRow = el("div", { className: "live-field" }, el("span", { text: "비서 접근" }), access);
  const call = el("button", { type: "button", className: "live-btn", onClick: () => {
    const person = view?.people.find(p => p.id === view.selected);
    if (!person) return;
    write("@" + person.name + " " + draft.value.replace(/^@\S+\s*/, ""));
    draft.focus(); draft.setSelectionRange(draft.value.length, draft.value.length);
  } });
  // Model and mode can be changed only where the local preview's runtime says so. Everywhere else they are read-only facts.
  const editor = el("div", { className: "live-settings" },
    el("label", { className: "live-field" }, el("span", { text: "실행 모델" }), model),
    el("div", { className: "live-field" }, el("span", { text: "실행 방식" }), way),
    el("div", { className: "live-save" }, save, tick));
  const facts = el("dl", { className: "live-facts", "aria-label": "모델과 실행 방식 · 읽기 전용" });
  const inspector = el("aside", { className: "live-inspector", "aria-label": "비서 설정" },
    el("header", { className: "live-card" }, face, el("div", { className: "live-who" }, who, where), chip,
      el("button", { type: "button", className: "live-close", text: "닫기", "aria-label": "비서 설정 닫기", onClick: () => { open = false; arrange(); } })),
    detail, accessRow, editor, facts, notice, el("div", { className: "live-save" }, call), el("h4", { text: "최근 활동" }), recent);
  const hint = el("p", { className: "live-hint", text: "끌기 회전 · Shift+끌기 이동 · 휠 확대 · 방향키·WASD 캐릭터 걷기 · 0 전체 보기 · Esc 닫기" });
  // Writing to the room from here lets the user call an assistant and watch it answer without leaving the office.
  // It is the room's one draft: what is typed here is what the composer under the office holds, and the other way round.
  const draft = el("textarea", { className: "live-draft", rows: "1", maxlength: "2000", autocomplete: "off",
    placeholder: "방에 글 보내기 · @이름으로 비서 호명", "aria-label": "방에 글 보내기" });
  const sent = el("span", { className: "live-sent", role: "status" });
  const post = tool("보내기", submit);
  let sending = false;
  function fit() { draft.style.height = "auto"; draft.style.height = Math.min(96, draft.scrollHeight + 2) + "px"; }
  function write(text) { draft.value = text; actions.draft?.write(text); fit(); }
  // Shows the room draft as it is now, when something other than typing here changed it.
  function follow() {
    const shared = actions.draft?.read();
    if (root.isConnected && shared !== undefined && shared !== draft.value) { draft.value = shared; fit(); }
  }
  async function submit() {
    const text = draft.value.trim();
    if (!text || sending) return;
    sending = true; post.disabled = true; sent.textContent = "";
    try {
      await actions.onSend(text);
      // The answer can arrive after the office was closed and a new draft begun below. Only what was sent is cleared.
      if (actions.draft) actions.draft.sent(text); else if (draft.value.trim() === text) draft.value = "";
      follow();
    } catch (err) { sent.textContent = actions.failure(err); }
    finally { sending = false; post.disabled = false; }
  }
  draft.addEventListener("input", () => { actions.draft?.write(draft.value); fit(); });
  draft.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); submit(); }
  });
  const composer = el("div", { className: "live-composer" }, draft, post, sent);
  const root = el("div", { className: "live-office" }, canvas, layer, hud, log, inspector, hint, composer);
  stage.append(root);
  draft.value = actions.draft?.read() ?? "";
  fit();
  model.onchange = () => { form.model = model.value; form.dirty = true; paint(); };

  let view = null, open = false, logOpen = false, shownLog = null, lastInsets = "";
  const form = { signature: "", model: "", mode: "", dirty: false };
  const insets = () => compact()
    ? { left: 8, right: 8, top: hud.offsetTop + hud.offsetHeight + 6, bottom: root.clientHeight - composer.offsetTop + 6 }
    : { left: log.hidden ? 0 : log.offsetWidth + 22, right: inspector.hidden ? 0 : inspector.offsetWidth + 22,
      top: hud.offsetHeight + 18, bottom: 76 };
  function arrange() {
    if (open && compact()) logOpen = false;
    log.hidden = !logOpen;
    inspector.hidden = !(open && view?.people.some(p => p.id === view.selected));
    logButton.setAttribute("aria-pressed", String(logOpen));
    const next = insets(), key = JSON.stringify(next);
    if (key !== lastInsets) {
      lastInsets = key;
      if (compact()) stage.parentElement.style.setProperty("--live-hud-bottom", next.top + "px");
      actions.onInsets(next);
    }
  }
  function paint() {
    if (!view) return;
    follow();
    const { people, states, selected, studio, entries, guest } = view;
    name.textContent = view.title || "3D 오피스";
    const counts = {};
    for (const person of people) { const state = states.get(person.id)?.state || "waiting"; counts[state] = (counts[state] || 0) + 1; }
    tally.replaceChildren(...order.filter(state => counts[state]).map(state => {
      const item = el("span", { text: stateLabels[state] + " " + counts[state] });
      item.dataset.state = state;
      return item;
    }));
    followButton.disabled = !selected;
    followButton.setAttribute("aria-pressed", String(!!selected && view.following === selected));

    if (entries !== shownLog) {
      shownLog = entries;
      const pinned = logList.scrollHeight - logList.clientHeight - logList.scrollTop < 8;
      logList.replaceChildren(...entries.slice(-90).map(entry => {
        const row = el("li", null, el("time", { text: clock(entry.at) }),
          entry.who && people.some(p => p.id === entry.who)
            ? el("button", { type: "button", text: entry.name, onClick: () => actions.onLocate(entry.who) })
            : el("b", { text: entry.name || "방" }),
          el("span", { text: entry.text }));
        row.dataset.kind = entry.kind;
        return row;
      }));
      logEmpty.hidden = entries.length > 0;
      if (pinned) logList.scrollTop = logList.scrollHeight;
    }

    const person = people.find(p => p.id === selected);
    arrange();
    if (!person || inspector.hidden) return;
    const status = states.get(person.id) || { state: "waiting", label: stateLabels.waiting, detail: "" };
    const { tile, identity } = portraitFor(person);
    face.classList.toggle("plan-original", !!identity);
    face.style.backgroundPosition = identity ? (identity - 3) * 50 + "% 0%" : (tile % 4) * 100 / 3 + "% " + Math.floor(tile / 4) * 50 + "%";
    face.dataset.on = String(person.on);
    who.textContent = person.name;
    where.textContent = (person.slot + 1) + "번 자리 · 지금 " + view.place(person.id);
    chip.textContent = status.label; chip.dataset.state = status.state;
    call.textContent = "@" + person.name + " 호명해서 묻기";
    call.disabled = !person.on;
    detail.textContent = status.detail;
    detail.hidden = !status.detail;
    accessRow.hidden = guest || !actions.canToggle;
    access.textContent = person.on ? "ON" : "OFF";
    access.setAttribute("aria-checked", String(person.on));
    access.setAttribute("aria-label", person.name + " 비서 접근");

    const binding = studio?.bindings.find(b => b.person === person.id), labels = studio?.labels || {};
    const editable = Boolean(binding && studio.editable && !guest);
    const allowed = editable && person.on && !studio.policy.leader_participant_id;
    editor.hidden = !editable;
    facts.hidden = editable;
    if (editable) {
      const signature = [person.id, binding.rev, studio.policy.assistant_auto_reply, (studio.models || []).join()].join("/");
      if (signature !== form.signature) {
        Object.assign(form, { signature, model: binding.model, mode: binding.mode, dirty: false });
        model.replaceChildren(...(studio.models || []).map(id => el("option", { value: id, text: labels.models?.[id] || id })));
        way.replaceChildren(...Object.entries(labels.modes || {}).map(([id, text]) => {
          const button = el("button", { type: "button", text, onClick: () => { form.mode = id; form.dirty = true; paint(); } });
          button.dataset.mode = id;
          return button;
        }));
      }
      model.value = form.model; model.disabled = !allowed;
      for (const button of way.children) {
        const id = button.dataset.mode;
        button.setAttribute("aria-pressed", String(id === form.mode));
        button.disabled = !allowed || (id !== "mention" && !studio.policy.assistant_auto_reply);
      }
      save.disabled = !allowed || !!view.notice.pending || !form.dirty;
      tick.hidden = binding.mode !== "schedule";
      tick.disabled = !allowed || !!view.notice.pending;
    } else {
      form.signature = "";
      // Only what the room handed this viewer is shown. A guest's roster carries no check interval, so that row says so
      // instead of showing a default as if it were the assistant's.
      const member = view.members?.get(person.id);
      const paced = member && (member.interval_minutes ?? member.check_interval_minutes) != null;
      const rows = binding
        ? [["실행 모델", labels.models?.[binding.model] || binding.model], ["실행 방식", labels.modes?.[binding.mode] || binding.mode]]
        : [["비서 종류", member ? kindMeta(member).label : unseen], ["방 호출 방식", calling[view.calling] || unseen],
          ["확인 주기", paced ? describeAssistantSchedule(member).inlineText : unseen]];
      facts.replaceChildren(...rows.flatMap(([term, value]) => [el("dt", { text: term }), el("dd", { text: value })]));
    }
    notice.textContent = view.notice.message || (!editable ? "모델과 실행 방식은 읽기 전용입니다."
      : !allowed ? "현재 방 정책 또는 비서 접근 설정으로 실행할 수 없습니다."
        : !studio.policy.assistant_auto_reply ? "이 방은 호명 전용입니다. 자동·예약은 방 대화 정책에서 자동 답변을 켠 뒤 고를 수 있습니다." : "");
    const mine = entries.filter(entry => entry.who === person.id).slice(-6).reverse();
    recent.replaceChildren(...(mine.length ? mine.map(entry => el("li", null, el("time", { text: clock(entry.at) }), el("span", { text: entry.text })))
      : [el("li", { className: "live-empty", text: "기록된 활동이 없습니다." })]));
  }
  const resize = actions.touch ? new ResizeObserver(arrange) : null;
  resize?.observe(root); resize?.observe(hud); resize?.observe(composer);
  arrange();
  return {
    canvas, layer, insets,
    render(next) { view = next; paint(); },
    reveal() { open = true; if (view) paint(); },
    dispose() { resize?.disconnect(); stage.parentElement?.style.removeProperty("--live-hud-bottom"); root.remove(); },
  };
}
