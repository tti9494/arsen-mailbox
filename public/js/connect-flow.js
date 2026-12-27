// 비서 부르기: 어디에 있나요 → 어떤 비서인가요 → 문구 보내기 → 기다리기 → 들어왔어요.
// 열쇠가 든 문구는 이 화면이 열려 있는 동안만 여기에 두고, 닫으면 버린다.
import { DEFAULT_INTERVAL_MINUTES, INTERVAL_PRESETS, errorMessage, kindMeta, validateIntervalMinutesInput, validateNameInput } from "./constants.js?v=2.3.0";
import { assistantDefault } from "./assistant-defaults.js?v=2.3.0";
import { buildAvatar, el, icon } from "./dom.js?v=2.3.0";
import { numberedAvatar } from "./participant-avatar.js?v=2.3.0";
import { recordKindUsage } from "./keystore.js?v=2.3.0&entry=3";
import { byokConnectFields } from "./assistant-connections.js?v=connection-3";
import { caution, chips, copyText, foldBox, josa, kindFace, linkRow, suggestName } from "./new-ui.js";

const LATE_MS = 3 * 60_000;
// 새 글 있음/없음 확인 프로그램으로 "새 글이 없으면 AI를 쓰지 않는다"를 실물에서 확인한 비서만 적는다. 아직 없다.
export const QUIET_CONFIRMED = Object.freeze([]);

const cloud = ["pickle", "muse", "cue", "instinct", "vooy", "keyring", "claude", "chatgpt", "gemini"];
const PLACES = {
  cloud: {
    heading: "어떤 비서인가요?",
    kinds: [...cloud.map((id) => ({ id, face: id, label: kindMeta({ kind: "assistant", ai_type: id }).label })),
      { id: "other", face: "other", label: "다른 비서" }],
  },
  pc: {
    heading: "어떤 프로그램인가요?",
    kinds: [
      { id: "claude", face: "claude", label: "클로드 코드", minutes: 5 },
      { id: "chatgpt", face: "chatgpt", label: "코덱스", minutes: 5 },
      { id: "gemini", face: "gemini", label: "제미나이 CLI", minutes: 5 },
      { id: "other", face: "other", label: "다른 프로그램" },
    ],
  },
};
// 비밀 입력 칸이 있다고 알려진 비서. 열쇠를 대화에 적지 않도록 문구와 열쇠를 따로 복사한다.
const SPLIT = ["muse", "instinct"];

const steps = (...items) => el("ol", { className: "ui-steps" },
  items.map(([text, state]) => el("li", { className: state ?? null }, el("span", null, text))));
const faces = (...ids) => el("span", { className: "face-stack" }, ids.map((id) => kindFace(id, "")));

/**
 * ctx: { roomName, trigger, valid, members, remembered, flags, submit, update, reissue, refresh,
 *        remember, onCopied, onAsk, onDeveloper, onAfterChange }
 * start: undefined(처음부터) | { reissue: participant } | { waiting: { participant, text, aside, copiedAt } }
 */
export function openConnectFlow(sheets, ctx, start) {
  let timer = null, trail = [], issued = null, disposed = false;
  const stop = () => { clearTimeout(timer); timer = null; };

  sheets.openSheet({
    title: "비서 부르기",
    trigger: ctx.trigger,
    initialFocus: "h1",
    onDispose: () => { disposed = true; stop(); issued = null; trail = []; },
    onBack: () => {
      if (trail.length < 2) return false;
      stop();
      trail.pop();
      trail.at(-1)();
      return true;
    },
    buildBody(body, close) {
      disposed = false;
      const alive = () => !disposed && body.isConnected && ctx.valid();
      const paint = (...nodes) => {
        stop();
        body.replaceChildren(...nodes.flat().filter(Boolean));
        body.closest(".sheet-backdrop").scrollTop = 0;
        body.querySelector("h1")?.focus({ preventScroll: true });
      };
      const go = (view) => { trail.push(view); view(); };
      const swap = (view) => { trail = []; go(view); };
      const h1 = (...lines) => el("h1", { tabindex: "-1" }, lines.map((line, i) => [i ? el("br") : null, line]));

      function where() {
        paint(h1("부르려는 비서는", "어디에 있나요?"),
          el("div", { className: "ui-rows ui-rows-big" },
            linkRow({ face: faces("pickle", "muse", "cue"), title: "클라우드 앱", dataset: { place: "cloud" },
              sub: "휴대폰 앱이나 웹사이트에서 쓰는 비서. 내 컴퓨터를 꺼도 답합니다.", onClick: () => go(() => pick("cloud")) }),
            linkRow({ face: faces("claude", "chatgpt", "gemini"), title: "내 컴퓨터", dataset: { place: "pc" },
              sub: "프로그램을 깔아서 쓰는 비서. 컴퓨터가 켜져 있을 때 답합니다.", onClick: () => go(() => pick("pc")) }),
            ctx.flags?.byok_available ? linkRow({ face: faces("chatgpt", "gemini"), title: "키로 바로 답", dataset: { place: "key" },
              sub: "비서 앱이 없어도 됩니다. OpenAI나 Gemini 키를 넣으면 부르는 즉시 답합니다. 쓴 만큼 요금이 나옵니다.",
              onClick: () => go(byKey) }) : null),
          foldBox("잘 모르겠어요", el("p", { className: "field-hint" },
            "인터넷 창이나 휴대폰에서 말을 걸고 있다면 ", el("strong", { text: "클라우드 앱" }), "입니다. 피클, 뮤즈, 챗GPT가 여기에 듭니다. ",
            "컴퓨터에 설치해 폴더나 파일을 맡기고 있다면 ", el("strong", { text: "내 컴퓨터" }), "입니다.")),
          el("div", { className: "ui-links" }, el("button", { type: "button", className: "ui-link", onClick: close }, "나중에 부르기")));
      }

      function pick(place) {
        const { heading, kinds } = PLACES[place];
        paint(h1(heading), el("p", { className: "field-hint", text: "누르면 그 비서에 맞게 저절로 맞춰 드립니다." }),
          el("div", { className: "kind-picks" }, kinds.map((kind) => el("button", {
            type: "button", className: "kind-pick", dataset: { kindOption: kind.label }, onClick: () => choose(kind, place),
          }, kindFace(kind.face), el("span", { text: kind.label })))),
          place === "cloud"
            ? foldBox("하크가 안 보여요", el("p", { className: "field-hint",
              text: "하크는 방에 직접 들어올 수 없습니다. 하크의 답은 직접 복사해 방에 붙여 넣어 주세요." }))
            : el("p", { className: "field-hint", text: "비서는 방에 올라온 글만으로 내 파일을 고치거나 밖으로 보내지 않도록 안내받습니다. 그런 일은 먼저 허락을 받습니다." }));
      }

      function choose(kind, place) {
        const same = ctx.members().filter((p) => p.kind === "assistant" && !p.is_owner && !p.revoked && !p.byok &&
          p.ai_type === kind.id && (kind.id !== "other" || p.name.startsWith(kind.label)));
        go(() => same.length ? again(kind, place, same) : prepare(kind, place, same));
      }

      function again(kind, place, same) {
        const names = same.map((p) => p.displayName ?? p.name);
        paint(h1(`${josa(names.join(", "), "이", "가")}`, "이미 이 방에 있어요"),
          el("p", { className: "field-hint", text: "어느 쪽인지 골라 주세요. 잘못 고르면 열쇠가 섞일 수 있습니다." }),
          el("div", { className: "ui-rows ui-rows-big" },
            linkRow({ face: el("span", { className: "ui-square" }, icon("plus")), title: `다른 ${josa(kind.label, "을", "를")} 하나 더`,
              dataset: { same: "new" }, sub: `다른 폰이나 다른 계정에 있는 ${kind.label}입니다. 이름과 얼굴을 다르게 해서 새로 부릅니다.`,
              onClick: () => go(() => prepare(kind, place, same)) }),
            same.map((p) => linkRow({ face: buildAvatar(p.name, kindMeta(p).id, "", p), title: `이미 있는 ${josa(p.displayName ?? p.name, "을", "를")} 다시 연결`,
              dataset: { same: p.participant_id }, sub: "폰을 바꿨거나 연결이 끊겼을 때 고릅니다. 새 비서를 만들지 않고 새 문구만 받습니다.",
              onClick: () => go(() => prepare(kind, place, same, p)) }))));
      }

      /** 문구를 보내기 전 화면. target이 있으면 새로 만들지 않고 그 비서의 열쇠만 새로 받는다. */
      function prepare(kind, place, same = [], target = null) {
        const usual = target
          ? { delivery: target.delivery === "get" ? "get" : "header", interval_minutes: target.interval_minutes ?? DEFAULT_INTERVAL_MINUTES }
          : { ...assistantDefault(kind.id, ctx.remembered), ...(place === "pc" ? { delivery: "header", interval_minutes: kind.minutes ?? DEFAULT_INTERVAL_MINUTES } : {}) };
        const name = el("input", { id: "add-member-name", className: "input", maxlength: "32", autocomplete: "off",
          value: target ? target.name : suggestName(kind.label, ctx.members(), same), disabled: Boolean(target) });
        let minutes = usual.interval_minutes;
        const custom = el("input", { className: "input", type: "number", inputmode: "numeric", min: "1", max: "43200",
          "aria-label": "직접 정한 분", value: INTERVAL_PRESETS.includes(minutes) ? "" : minutes,
          onInput: () => { if (custom.value) minutes = custom.value; } });
        const split = el("input", { type: "checkbox", id: "connect-split", checked: place === "cloud" && SPLIT.includes(kind.id), onChange: sync });
        const address = el("input", { type: "checkbox", id: "connect-address", checked: usual.delivery === "get", onChange: sync });
        const creation = crypto.randomUUID();
        const error = el("p", { className: "composer-feedback", role: "alert", hidden: true });
        const say = (text) => { error.textContent = text; error.hidden = !text; };
        const send = el("button", { type: "button", className: "btn btn-primary btn-block ui-main", dataset: { copyText: "" }, onClick: issue });
        const list = el("div"), key = el("div");
        function sync() {
          const who = name.value.trim() || kind.label;
          send.replaceChildren(icon("copy"), split.checked ? "문구 복사" : "연결 문구 복사");
          list.replaceChildren(steps(["아래 단추를 눌러 복사합니다"],
            [place === "pc" ? `컴퓨터에서 ${josa(who, "을", "를")} 열고 붙여 넣어 보냅니다` : `${who} 채팅에 붙여 넣고 보냅니다`],
            ...(split.checked ? [["비밀 입력 칸이 뜨면 열쇠를 따로 넣습니다"]] : [])));
          key.replaceChildren(split.checked
            ? el("p", { className: "ui-ok" }, icon("check", "icon-sm"), el("span", { text: "이 문구에는 열쇠가 없습니다. 열쇠는 다음에 따로 복사합니다." }))
            : caution(address.checked
              ? `이 방의 열쇠가 주소 안에 들어 있습니다. ${who}에게만 보내세요.`
              : `이 방의 열쇠가 들어 있습니다. ${who}에게만 보내세요.`));
        }
        name.addEventListener("input", sync);
        async function issue() {
          if (send.disabled || !alive()) return;
          say("");
          const wrong = target ? "" : validateNameInput(name.value);
          const time = validateIntervalMinutesInput(minutes);
          if (wrong || time.error) { say(wrong || time.error); options.open = true; return; }
          const taken = !target && ctx.members().some((p) => !p.revoked && p.name.normalize("NFC").toLowerCase() === name.value.normalize("NFC").trim().toLowerCase());
          if (taken) { say("이 방에서 이미 쓰는 이름입니다. 다른 이름을 적어 주세요."); options.open = true; name.focus(); return; }
          send.disabled = true;
          const delivery = address.checked ? "get" : "header";
          try {
            if (!issued) {
              const baseline = target?.last_read_at ?? null;
              const result = target ? await ctx.reissue(target.participant_id, { delivery, interval_minutes: time.minutes })
                : await ctx.submit({ name: name.value.trim(), kind: "assistant", ai_type: kind.id, delivery,
                  interval_minutes: time.minutes, creation_id: creation });
              if (!alive()) return;
              if (result.recovered) {
                // 만들어졌지만 응답을 못 받았던 비서: 열쇠는 다시 볼 수 없으니 새로 받는다.
                Object.assign(result, await ctx.reissue(result.participant_id, { delivery, interval_minutes: time.minutes }));
                if (!alive()) return;
              }
              issued = { id: target?.participant_id ?? result.participant_id, name: target?.name ?? result.name ?? name.value.trim(), kind, place, baseline,
                text: result.connection_text || result.assistant_text, bare: result.text_without_key, key: result.key,
                split: split.checked && Boolean(result.text_without_key), off: result.assistant_enabled === 0 || result.assistant_enabled === false };
              if (!target) {
                recordKindUsage(kind.id);
                if (same.length) void giveFace(issued.id, kind, same.length + 1);
              }
              void ctx.onAfterChange?.();
            }
            const copied = await copyText(issued.split ? issued.bare : issued.text);
            if (!alive() || !issued) return;
            swap(() => copied ? afterText() : byHand(false));
          } catch (failure) {
            if (!alive()) return;
            say(failure?.code === "quota" ? "이 방의 참가자 자리가 가득 찼습니다. 안 쓰는 참가자를 내보내거나 설정에서 자리를 늘려 주세요."
              : failure?.code ? errorMessage(failure) : failure.message);
          } finally { send.disabled = false; }
        }
        const options = foldBox("직접 맞추기",
          el("p", { className: "field-hint", text: `그대로 두어도 됩니다. 지금은 ${usual.interval_minutes}분마다 확인하고, 답한 뒤 3분 동안은 더 자주 확인하도록 맞춰 두었습니다.` }),
          target || same.length ? null : el("div", { className: "field" }, el("label", { for: name.id, text: "방에서 부를 이름" }), name),
          el("div", { className: "field" }, el("span", { className: "field-label", text: "확인 주기" }),
            chips("확인 주기", INTERVAL_PRESETS.map((n) => [n, `${n}분`]), minutes, (n) => { minutes = n; custom.value = ""; }),
            el("label", { className: "ui-inline" }, custom, el("span", { text: "분마다" }))),
          el("label", { className: "check-row" }, split, el("span", null, "열쇠를 따로 복사하기",
            el("small", { text: "비밀 입력 칸이 있는 비서에게 좋습니다." }))),
          el("label", { className: "check-row" }, address, el("span", null, "열쇠를 주소에 넣기",
            el("small", { text: "주소만 열 수 있는 비서에게 씁니다. 주소가 기록에 남을 수 있어 덜 안전합니다." }))),
          !target && ctx.remember ? el("button", { type: "button", className: "ui-link", onClick: async (event) => {
            const button = event.currentTarget, time = validateIntervalMinutesInput(minutes);
            if (time.error) return say(time.error);
            button.disabled = true;
            try {
              await ctx.remember({ ai_type: kind.id, delivery: address.checked ? "get" : "header", interval_minutes: time.minutes });
              button.textContent = "기억했습니다";
            } catch (failure) { say(errorMessage(failure)); button.disabled = false; }
          } }, `다음에도 ${josa(kind.label, "은", "는")} 이렇게 맞추기`) : null,
          target ? null : el("button", { type: "button", className: "ui-link", onClick: () => ctx.onDeveloper() }, "개발자용 연결 설정"));
        sync();
        const first = same.length && !target;
        paint(el("div", { className: "ui-who" }, target ? buildAvatar(target.name, kindMeta(target).id, "avatar-xl", target) : kindFace(kind.face, "avatar-xl"),
          target ? h1(`${target.displayName ?? target.name}의`, "새 문구를 만듭니다") : h1(`${kind.label}에게 보낼`, "문구를 준비했어요")),
        target ? el("p", { className: "field-hint", text: "복사하면 먼저 쓰던 열쇠는 바로 못 쓰게 되고, 이름과 글은 그대로 남습니다." }) : null,
        first ? el("div", { className: "field" }, el("label", { for: name.id, text: "방에서 부를 이름" }), name,
          el("p", { className: "field-hint", text: `먼저 있는 ${josa(same.map((p) => p.displayName ?? p.name).join(", "), "과", "와")} 헷갈리지 않게 다른 이름과 다른 색 얼굴을 씁니다. 두 열쇠를 한 앱에 넣으면 그 앱이 두 번 답할 수 있습니다.` })) : null,
        list, send, key, error, options);
      }

      async function giveFace(id, kind, number) {
        const { avatarSrc } = kindMeta({ kind: "assistant", ai_type: kind.id });
        if (!avatarSrc) return;
        try {
          await ctx.update(id, { avatar_webp: await numberedAvatar(avatarSrc, number) });
          void ctx.onAfterChange?.();
        } catch { /* 얼굴을 못 바꿔도 연결은 계속한다. 이름이 이미 다르다. */ }
      }

      const afterText = () => issued.split ? secret() : arrived(false);

      function byHand(secretOnly) {
        const box = el("textarea", { className: "input copy-by-hand", readonly: true, rows: secretOnly ? 3 : 8,
          "aria-label": secretOnly ? "열쇠" : "연결 문구", onFocus: (e) => e.currentTarget.select() });
        box.value = secretOnly ? issued.key : issued.split ? issued.bare : issued.text;
        const note = el("p", { className: "field-hint", role: "status" });
        paint(h1("한 번만 더", "눌러 주세요"),
          el("p", { text: "이 브라우저가 자동 복사를 막았습니다. 아래 단추로 복사하거나, 글을 길게 눌러 전체 선택한 뒤 복사해 주세요." }),
          el("button", { type: "button", className: "btn btn-primary btn-block ui-main", dataset: { copyText: "" }, onClick: async () => {
            if (await copyText(box.value)) next();
            else { box.focus(); box.select(); note.textContent = "글을 선택해 두었습니다. 복사한 뒤 아래 단추를 눌러 주세요."; }
          } }, icon("copy"), secretOnly ? "열쇠 복사" : "문구 복사"), note, box,
          el("button", { type: "button", className: "btn btn-block", onClick: () => next() }, "직접 복사했어요"));
        function next() { box.value = ""; swap(secretOnly ? () => arrived(false) : afterText); }
      }

      function secret() {
        paint(el("div", { className: "ui-who" }, kindFace(issued.kind.face, "avatar-xl"), h1("이제 열쇠를", "따로 넣어 주세요")),
          el("p", null, `${josa(issued.name, "이", "가")} `, el("strong", { text: "비밀 입력 칸" }), "을 띄우면 거기에 열쇠를 붙여 넣으세요. 대화 칸에는 넣지 마세요."),
          el("button", { type: "button", className: "btn btn-primary btn-block ui-main", onClick: async () => {
            const copied = await copyText(issued.key);
            if (alive() && issued) swap(() => copied ? arrived(false) : byHand(true));
          } }, icon("copy"), "열쇠 복사"),
          caution("이 방을 여는 열쇠입니다. 비밀 입력 칸에만 넣으세요."),
          el("div", { className: "ui-links" }, el("button", { type: "button", className: "ui-link", onClick: () => {
            issued.split = false;
            copyText(issued.text).then((copied) => { if (alive() && issued) swap(() => copied ? arrived(false) : byHand(false)); });
          } }, "비밀 입력 칸이 안 떠요. 열쇠가 든 문구로 복사")));
      }

      const seat = () => ctx.members().find((p) => p.participant_id === issued?.id);

      /** 문구를 복사한 뒤. 서버가 읽기를 확인할 때까지 기다리고, 3분이 지나면 점검할 것을 보여 준다. */
      function arrived(late) {
        issued.copiedAt ??= Date.now();
        if (!issued.told) {
          issued.told = true;
          ctx.onCopied?.(issued.id, issued.name, issued.text, issued.split ? { bare: issued.bare, key: issued.key } : null);
        }
        const status = el("p", { className: "field-hint", role: "status", text: "" });
        const face = buildAvatar(issued.name, issued.kind.id, "avatar-xl", seat());
        const recopy = async () => {
          const copied = await copyText(issued.split ? issued.bare : issued.text);
          if (!alive() || !issued) return;
          if (!copied) return swap(() => byHand(false));
          issued.copiedAt = Date.now();
          if (late || issued.split) swap(afterText);
          else status.textContent = "다시 복사했습니다.";
        };
        if (late) {
          paint(el("div", { className: "ui-who" }, face, h1(josa(issued.name, "이", "가"), "아직 안 왔어요")),
            el("p", { className: "field-hint", text: "3분이 지났습니다. 대개 아래 셋 중 하나입니다. 들어오면 이 화면이 저절로 바뀝니다." }),
            steps([[`붙여 넣은 뒤 `, el("strong", { text: "보내기" }), "까지 눌렀는지 봐 주세요."]],
              [`${josa(issued.name, "이", "가")} “진행할까요?” 하고 물었다면 “네”라고 답해 주세요.`],
              [issued.place === "pc" ? "컴퓨터가 켜져 있고 프로그램이 열려 있는지 봐 주세요." : "인터넷 접속을 허락해 달라고 하면 허락해 주세요."]),
            el("button", { type: "button", className: "btn btn-primary btn-block ui-main", onClick: recopy }, icon("copy"), "문구 다시 복사"),
            el("div", { className: "ui-rows" },
              linkRow({ face: el("span", { className: "ui-square" }, icon("refresh")), title: "새 문구로 다시 하기", sub: "먼저 만든 열쇠는 바로 못 쓰게 됩니다.",
                onClick: () => { const p = seat(), { kind, place } = issued; if (!p) return; issued = null; swap(() => prepare(kind, place, [], p)); } }),
              linkRow({ face: el("span", { className: "ui-square" }, icon("plus")), title: "다른 비서로 하기", sub: "지금 기다리는 비서는 그대로 둡니다.",
                onClick: () => { issued = null; swap(where); } })), status);
        } else {
          paint(el("div", { className: "ui-who" }, face, h1(josa(issued.name, "을", "를"), "기다리고 있어요")),
            issued.off ? caution("이 비서는 지금 꺼져 있습니다. 비서 설정에서 ‘이 방에서 쓰기’를 켜야 들어옵니다.") : null,
            steps(["문구를 복사했습니다", "is-done"], [el("strong", { text: `${issued.name} 채팅에 붙여 넣고 보내세요` })],
              [`${josa(issued.name, "이", "가")} 들어오면 이 화면이 저절로 바뀝니다`, "is-later"]),
            el("div", { className: "chat-hint", "aria-hidden": "true" },
              el("div", null, kindFace(issued.kind.face, ""), el("strong", { text: issued.name })),
              el("div", { className: "chat-hint-box" }, el("span", { text: "[ARSEN 우편함 연결] 당신은…" }), el("span", null, icon("send", "icon-sm")))),
            el("p", { className: "ui-waiting", role: "status" }, el("i", { "aria-hidden": "true" }), `${josa(issued.name, "이", "가")} 오는지 보고 있습니다`),
            el("div", { className: "ui-links" },
              el("button", { type: "button", className: "ui-link", onClick: recopy }, "문구 다시 복사"),
              el("button", { type: "button", className: "ui-link", onClick: close }, "방에서 기다리기")), status);
        }
        watch(late);
      }

      function watch(late) {
        stop();
        timer = setTimeout(async () => {
          if (!alive() || !issued) return;
          if (document.visibilityState !== "hidden") {
            try { await ctx.refresh(); } catch { /* 다음 차례에 다시 본다 */ }
          }
          if (!alive() || !issued) return;
          const p = seat();
          if (p?.last_read_at && p.last_read_at !== issued.baseline) return done(p);
          if (!late && Date.now() - issued.copiedAt >= LATE_MS) return swap(() => arrived(true));
          watch(late);
        }, late ? 15_000 : 6_000);
      }

      function done(p) {
        const name = p.displayName ?? p.name;
        issued = null;
        swap(() => paint(el("div", { className: "ui-arrived" }, buildAvatar(p.name, kindMeta(p).id, "avatar-xl", p),
          h1(`${josa(name, "이", "가")} 들어왔어요`),
          el("p", { className: "field-hint", text: `이제 ‘${ctx.roomName}’ 방에서 @${p.name} 하고 부르면 답합니다.` }),
          el("button", { type: "button", className: "btn btn-primary btn-block ui-main", dataset: { firstAsk: "" },
            onClick: () => { close(); ctx.onAsk(p.participant_id); } }, `${name}에게 첫 부탁 하기`),
          el("button", { type: "button", className: "ui-link", onClick: () => swap(where) }, "비서 하나 더 부르기"))));
      }

      function byKey() {
        let provider = "chatgpt";
        const fields = byokConnectFields();
        const name = el("input", { id: "byok-name", className: "input", maxlength: "32", autocomplete: "off",
          value: suggestName("바로 비서", ctx.members(), []) });
        const error = el("p", { className: "composer-feedback", role: "alert", hidden: true });
        const save = el("button", { type: "submit", className: "btn btn-primary btn-block ui-main", text: "저장하고 부르기" });
        const creation = crypto.randomUUID();
        paint(h1("키를 한 번만 넣으면", "바로 답합니다"),
          el("p", { className: "field-hint", text: "비서 앱도, 확인 주기도 필요 없습니다. @이름으로 부르고 보내기에 동의한 글에만 답하고, 그때만 요금이 나옵니다." }),
          el("form", { className: "ui-stack", onSubmit: async (event) => {
            event.preventDefault();
            error.hidden = true;
            try {
              const wrong = validateNameInput(name.value);
              if (wrong) throw new Error(wrong);
              const byok = fields.values(provider === "chatgpt" ? "openai" : "gemini");
              save.disabled = true;
              const result = await ctx.submit({ name: name.value.trim(), kind: "assistant", ai_type: provider, delivery: "header", byok, creation_id: creation });
              fields.reset();
              await ctx.onAfterChange?.();
              if (!alive()) return;
              done(ctx.members().find((p) => p.participant_id === result.participant_id) ?? { ...result, name: name.value.trim(), kind: "assistant", ai_type: provider });
            } catch (failure) {
              error.textContent = failure?.code ? errorMessage(failure) : failure.message;
              error.hidden = false;
              save.disabled = false;
            }
          } },
          el("div", { className: "field" }, el("span", { className: "field-label", text: "어느 회사 키인가요?" }),
            chips("키를 준 회사", [["chatgpt", "OpenAI"], ["gemini", "Gemini"]], provider, (next) => { provider = next; })),
          el("div", { className: "field" }, el("label", { for: name.id, text: "방에서 부를 이름" }), name),
          fields.fields, error, save));
      }

      if (start?.reissue) {
        const p = start.reissue;
        go(() => prepare({ id: p.ai_type || "other", face: p.ai_type || "other", label: p.name }, "cloud", [], p));
      } else if (start?.waiting) {
        const { participant: p, text, aside, copiedAt } = start.waiting; // aside: 열쇠를 따로 넣던 비서는 다시 열어도 따로 넣는다
        issued = { id: p.participant_id, name: p.name, kind: { id: p.ai_type || "other", face: p.ai_type || "other", label: p.name }, place: "cloud",
          baseline: p.last_read_at ?? null, text, ...aside, split: Boolean(aside), told: true, copiedAt };
        go(() => arrived(Date.now() - copiedAt >= LATE_MS));
      } else go(where);
    },
  });
}
