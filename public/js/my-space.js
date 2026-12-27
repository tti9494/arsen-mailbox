// 내 공간: 모아보기, 공간 하나, 꾸미기, 내 비서방 만들기.
// 공간 코드는 space-code.js가 확인한 색, 숫자, 정해진 이름만 쓴다. 붙여 넣은 글은 JSON.parse로만 읽고 실행하지 않는다.
import { apiRequest } from "./api.js?v=2.3.0";
import { errorMessage } from "./constants.js?v=2.3.0";
import { appendNodes, el, icon } from "./dom.js?v=2.3.0";
import { chips, copyText, foldBox, josa, linkRow } from "./new-ui.js";
import { BASES, FLOORS, LIGHT, PALETTE, PROPS, SPACE_LIMIT, SPACE_NAME_MAX, codeFromTheme, readPastedSpace, sceneFromCode, spaceRequest, spaceText } from "./space-code.js";
import { catalog, ownProduct, roomThemes, sceneData } from "../space/themes.js";
import { floorPicture } from "../space/floor-picture.js";

const SOURCE = "https://github.com/tti9494/arsen-mailbox";
const MAIN_COLORS = ["leather", "sage", "oak", "birch", "leaf", "signal"];
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("mailbox-room-scene") : null;
const REFUSALS = {
  settings_changed: "다른 창에서 먼저 바뀌었습니다. 뒤로 갔다가 다시 열어 주세요.",
  quota: `내가 만든 공간은 ${SPACE_LIMIT}개까지 둘 수 있습니다. 안 쓰는 공간을 먼저 지워 주세요.`,
  invalid_space_code: "공간 코드에 맞지 않는 값이 있습니다. 바뀐 것은 없습니다.",
  space_in_use: "쓰는 방이 있어 지울 수 없습니다. 그 방에 다른 공간을 먼저 골라 주세요.",
};
const say = (error) => REFUSALS[error?.code] ?? errorMessage(error);
const isOwn = (product) => Boolean(product.code);

/** 3D를 못 여는 기기에서는 위에서 본 그림이 그대로 남는다. */
async function openStudio(canvas, scene) {
  if ((navigator.deviceMemory && navigator.deviceMemory <= 2) || navigator.connection?.saveData) return null;
  try {
    const { createStudio } = await import("../space/studio.js");
    const studio = await createStudio(canvas, el("div"), () => {}, scene);
    studio.render({ people: [], view: "map", page: 0, zoom: false, selected: "", speakers: [], angle: 0, overrides: {}, run: 0, activity: () => ({ state: "unknown", label: "" }) });
    return studio;
  } catch { return null; }
}

/** 기본 공간 그림은 실제 3D 화면을 찍어 둔 것이고, 내 공간은 내 색으로 그 자리에서 그린다. */
export const pictureOf = (product) => product.code ? floorPicture(sceneFromCode(product.code)) : `/space/themes/${product.room_scene}-3d.webp`;
function picture(product, className = "space-picture") {
  return el("img", { className, src: pictureOf(product), alt: "", width: 720, height: 480, dataset: { own: isOwn(product) || null } });
}
const fullButton = (name, onClick) => el("button", { type: "button", className: "ui-link space-full", "aria-label": `${name} 3D로 크게 보기`, onClick }, "3D로 크게 보기");
const alertLine = () => {
  const node = el("p", { className: "composer-feedback", role: "alert", hidden: true });
  return [node, (text) => { node.textContent = text; node.hidden = !text; }];
};
const errorOr = async (tell, work) => { try { tell(""); return await work(); } catch (error) { tell(say(error)); return null; } };

/**
 * ctx: { sheets, guest, room: 지금 방 id, rooms: () => [{ room_id, name }], auth: () => 인증, enter(roomId, product, back), people() }
 */
export function openSpaces(ctx, trigger) {
  const { sheets, guest } = ctx;
  const api = (path = "", method = "GET", body) => apiRequest("/api/custom-spaces" + path, { ...ctx.auth(), ...(method === "GET" ? {} : { method, body }) });
  const roomName = (id) => ctx.rooms().find((room) => room.room_id === id)?.name ?? "이 방";
  const changed = (ids) => ids.forEach((id) => channel?.postMessage(id));
  const enter = (room, product) => { if (room) ctx.enter(room, product); };

  async function load() {
    const official = await catalog();
    if (guest) {
      const now = await roomThemes(ctx.room, ctx.auth).read();
      const own = now.custom ? [ownProduct({ id: now.room_scene, ...now.custom })] : [];
      return { official, own, rooms: [{ room_id: ctx.room, room_scene: now.room_scene }], limit: 0 };
    }
    const mine = await api();
    return { official, own: mine.spaces.map((space) => ({ ...ownProduct(space), key: space.id, revision: space.revision, undo: space.has_previous })), rooms: mine.rooms, limit: mine.limit };
  }
  const sceneOf = (data, id) => [...data.official, ...data.own].find((product) => product.id === id) ?? data.official[0];
  const codeOf = async (product) => product.code ?? codeFromTheme(product.room_scene, await sceneData(product));

  /** 화면마다 새로 읽는다. 읽는 동안 다른 화면으로 넘어갔으면 버린다. */
  function page(title, build, more = {}) {
    sheets.openSheet({ title, trigger, initialFocus: "h1", ...more, async buildBody(body, close) {
      const wait = el("p", { className: "field-hint", role: "status", text: "공간을 불러오는 중" });
      body.append(wait);
      try {
        const data = await load();
        if (!body.isConnected) return;
        wait.remove();
        await build(body, data, close);
        body.querySelector("h1")?.focus({ preventScroll: true });
      } catch (error) { if (body.isConnected) { wait.setAttribute("role", "alert"); wait.textContent = say(error); } }
    } });
  }

  /** 큰 3D 그림 하나와 그 아래 한 줄. 고르면 그림이 바로 바뀌고, 방에는 단추를 눌러야 쓰인다. */
  function gallery() {
    let studio = null;
    page("내 공간", async (body, data) => {
      const row = () => data.rooms.find((item) => item.room_id === ctx.room);
      const [error, tell] = alertLine(), done = el("p", { className: "field-hint", role: "status" });
      const all = guest ? [sceneOf(data, row()?.room_scene)] : [...data.official, ...data.own];
      let chosen = sceneOf(data, row()?.room_scene), before = null, turn = 0;
      const flat = picture(chosen), canvas = el("canvas", { className: "space-canvas", role: "img", "aria-label": "고른 공간의 3D 그림", hidden: true });
      const stage = el("div", { className: "space-stage" }, flat, canvas), name = el("h2", {}), about = el("p", { className: "field-hint" });
      const strip = el("div", { className: "space-strip", role: "group", "aria-label": "공간 고르기", dataset: { spaces: "choose" } });
      const use = el("button", { type: "button", className: "btn btn-primary space-use", onClick: () => put(chosen, true) });
      const undo = el("button", { type: "button", className: "ui-link", hidden: true, onClick: () => { chosen = before; void show(); void put(chosen, false); } }, "조금 전 공간으로 되돌리기");
      const put = (product, keep) => errorOr(tell, async () => {
        const now = row(), old = sceneOf(data, now.room_scene);
        now.room_scene = (await roomThemes(ctx.room, ctx.auth).apply(product, now.room_scene)).room_scene;
        before = keep ? old : null;
        changed([ctx.room]);
        done.textContent = keep ? `${roomName(ctx.room)} 방에 ‘${product.name}’ 공간을 적용했습니다.` : `‘${product.name}’ 공간으로 되돌렸습니다.`;
        paint();
      });
      function paint() {
        const using = row()?.room_scene === chosen.id;
        name.textContent = chosen.name;
        stage.dataset.scene = chosen.code ? "own" : chosen.room_scene;
        about.textContent = using ? "이 방에서 쓰는 중" : chosen.summary ?? "내가 만든 공간";
        use.textContent = using ? "이 방에서 쓰는 중" : "이 방에 쓰기";
        use.disabled = using;
        use.hidden = guest;
        undo.hidden = !before;
        for (const button of strip.children) button.setAttribute("aria-pressed", String(button.dataset.pick === chosen.id));
      }
      async function show() {
        const mine = ++turn;
        paint();
        flat.src = pictureOf(chosen);
        const scene = await sceneData(chosen).catch(() => null);
        if (mine === turn && studio && scene) studio.setScene(scene);
      }
      strip.append(...all.map((product) => el("button", { type: "button", className: "space-pick", dataset: { pick: product.id }, onClick: () => { chosen = product; done.textContent = ""; tell(""); void show(); } },
        picture(product), el("span", { text: product.name }))));
      paint();
      const link = (text, onClick, label) => el("button", { type: "button", className: "btn", "aria-label": label, onClick }, text);
      const others = ctx.rooms().filter((room) => room.room_id !== ctx.room && data.rooms.some((item) => item.room_id === room.room_id));
      body.classList.add("space-wide", "space-show");
      appendNodes(body, el("h1", { tabindex: "-1", text: "내 공간" }),
        guest ? el("p", { className: "field-hint", text: "이 방의 공간을 크게 볼 수 있습니다. 꾸미기는 방 주인만 합니다." }) : null,
        stage,
        el("div", { className: "space-now" }, el("div", {}, name, about),
          el("div", { className: "space-now-actions" }, use, link("들어가기", () => enter(ctx.room, chosen), `${chosen.name} 3D로 크게 보기`),
            guest ? null : link("꾸미기", () => editor(chosen.id, row()?.room_scene === chosen.id ? ctx.room : undefined)), guest ? null : link("다른 방에 쓰기", () => detail(chosen.id)))),
        error, done, undo, guest ? null : strip,
        guest ? null : el("button", { type: "button", className: "btn space-make", onClick: maker }, icon("plus", "icon-sm"), "내 비서방 만들기"),
        others.length ? foldBox(`다른 방 ${others.length}곳`, el("div", { className: "space-grid", dataset: { spaces: "rooms" } }, others.map((room) => {
          const product = sceneOf(data, data.rooms.find((item) => item.room_id === room.room_id).room_scene);
          return el("article", { className: "space-card", dataset: { space: product.id } },
            el("button", { type: "button", className: "space-open", "aria-label": `${room.name} 열기`, onClick: () => detail(product.id) }, picture(product),
              el("strong", { text: room.name }), el("small", { text: product.name })),
            el("div", { className: "space-card-actions" }, fullButton(room.name, () => enter(room.room_id)),
              el("button", { type: "button", className: "ui-link", "aria-label": `${room.name} 꾸미기`, onClick: () => editor(product.id, room.room_id) }, "꾸미기")));
        }))) : null);
      const first = await sceneData(chosen).catch(() => null), made = first && await openStudio(canvas, first);
      if (!body.isConnected) { made?.dispose(); return; }
      if (made) {
        studio = made; canvas.hidden = false; flat.hidden = true; void show();
        canvas.addEventListener("webglcontextlost", () => { studio = null; canvas.hidden = true; flat.hidden = false; }, { once: true });
      }
    }, { onDispose: () => { const old = studio; studio = null; old?.dispose(); } });
  }

  function detail(id) {
    if (guest) return enter(ctx.room, null);
    page("공간", (body, data) => {
      const product = sceneOf(data, id);
      const [error, tell] = alertLine(), done = el("p", { className: "field-hint", role: "status" });
      const list = el("div", { className: "ui-rows" });
      const paint = () => list.replaceChildren(...ctx.rooms().flatMap((room) => {
        const row = data.rooms.find((item) => item.room_id === room.room_id);
        if (!row) return [];
        const using = row.room_scene === product.id;
        return [el("div", { className: "ui-row-static" }, el("span", { className: "ui-row-text" }, el("strong", { text: room.name }),
          el("small", { text: using ? "지금 이 공간을 씁니다" : sceneOf(data, row.room_scene).name })),
        el("button", { type: "button", className: "btn", disabled: using, "aria-label": `${room.name} 방에 쓰기`, onClick: () => errorOr(tell, async () => {
          const result = await roomThemes(room.room_id, ctx.auth).apply(product, row.room_scene);
          row.room_scene = result.room_scene;
          changed([room.room_id]);
          done.textContent = `${room.name} 방에 ‘${product.name}’ 공간을 적용했습니다.`;
          paint();
        }) }, using ? "쓰는 중" : "이 방에 쓰기"))];
      }));
      paint();
      const copyLabel = el("span", { text: "공간 코드 복사" });
      const byHand = el("textarea", { className: "input copy-by-hand", rows: "5", readonly: true, hidden: true, "aria-label": "공간 코드" });
      let sure = false;
      body.append(el("h1", { tabindex: "-1", text: product.name }), picture(product),
        el("button", { type: "button", className: "btn btn-primary ui-main", onClick: () => enter(ctx.room, product) }, "3D로 크게 보기"),
        el("button", { type: "button", className: "btn", onClick: () => editor(product.id) }, icon("edit", "icon-sm"), isOwn(product) ? "꾸미기" : "복사해서 꾸미기"),
        el("h2", { text: "어느 방에 쓸까요?" }), list, error, done,
        el("div", { className: "ui-links ui-section" },
          el("button", { type: "button", className: "ui-link", onClick: async () => {
            const text = spaceText(await codeOf(product));
            if (await copyText(text)) copyLabel.textContent = "코드를 복사했습니다";
            else { byHand.value = text; byHand.hidden = false; byHand.focus(); byHand.select(); }
          } }, icon("copy", "icon-sm"), copyLabel),
          isOwn(product) ? el("button", { type: "button", className: "ui-link space-delete", onClick: async (event) => {
            if (data.rooms.some((row) => row.room_scene === product.id)) return tell("쓰는 방이 있어 지울 수 없습니다. 그 방에 다른 공간을 먼저 골라 주세요.");
            if (!sure) { sure = true; event.currentTarget.textContent = "한 번 더 누르면 지웁니다"; return; }
            if (await errorOr(tell, () => api("/" + product.key, "DELETE", {}))) sheets.back();
          } }, "이 공간 지우기") : null),
        byHand, el("p", { className: "field-hint", text: "공간 코드에는 색, 조명, 소품만 들어갑니다. 방 이름, 대화, 열쇠는 들어가지 않습니다." }));
    });
  }

  /** room이 있으면 저장할 때 그 방에 바로 적용한다. start는 붙여 넣은 코드처럼 아직 저장하지 않은 시작점이다. */
  function editor(id, room, start) {
    let studio = null, dirty = false, warned = false, frame = 0, tell = () => {};
    page("꾸미기", async (body, data) => {
      let product = start ? { ...start, id: "" } : sceneOf(data, id);
      let saved = await codeOf(product), code = structuredClone(saved);
      if (!body.isConnected) return;
      const official = !isOwn(product);
      const [error, show] = alertLine();
      tell = show;
      const done = el("p", { className: "field-hint", role: "status" });
      const flat = picture({ code }), canvas = el("canvas", { className: "space-canvas", role: "img", "aria-label": "꾸미는 공간 미리보기", hidden: true });
      const stage = el("div", { className: "space-stage" }, flat, canvas);
      const name = el("input", { id: "space-name", className: "input", maxlength: String(SPACE_NAME_MAX), autocomplete: "off",
        value: official ? `내 ${product.name}` : product.name, onInput: () => { dirty = true; } });
      const paint = () => {
        frame = 0;
        const scene = sceneFromCode(code);
        stage.style.backgroundColor = code.back;
        if (studio) studio.setScene(scene); else flat.src = floorPicture(scene);
      };
      const touch = () => { dirty = true; warned = false; done.textContent = ""; frame ||= requestAnimationFrame(paint); };
      const controls = el("div", { className: "ui-stack" });
      const swatch = (label, read, write) => el("label", { className: "space-swatch" },
        el("input", { type: "color", value: read(), onInput: (event) => { write(event.currentTarget.value.toLowerCase()); touch(); } }), el("span", { text: label }));
      const slider = (label, idText, min, max, value, write) => el("div", { className: "field" }, el("label", { for: idText, text: label }),
        el("input", { id: idText, type: "range", min, max, step: "0.01", value, onInput: (event) => { write(Number(event.currentTarget.value)); touch(); } }));
      function build() {
        const opened = controls.querySelector("details")?.open;
        let bright = code.light[1], warm = (code.light[0] - code.light[2]) / (2 * bright);
        const relight = () => { code.light = [bright * (1 + warm), bright, bright * (1 - warm)].map((n) => Math.round(Math.min(LIGHT.max, Math.max(LIGHT.min, n)) * 1000) / 1000); };
        const colors = (keys) => el("div", { className: "space-swatches" }, keys.map((key) => swatch(PALETTE[key][1], () => code.palette[key], (value) => { code.palette[key] = value; })));
        const more = foldBox("색 더 보기", colors(Object.keys(PALETTE).filter((key) => !MAIN_COLORS.includes(key))));
        more.open = Boolean(opened);
        controls.replaceChildren(
          el("h2", { text: "분위기" }),
          chips("분위기", Object.entries(BASES), code.base, async (base) => {
            const next = codeFromTheme(base, await sceneData({ room_scene: base }));
            code = next; build(); touch();
          }),
          el("h2", { text: "소품" }), chips("소품", Object.entries(PROPS), code.props, (props) => { code.props = props; touch(); }),
          el("h2", { text: "조명" }),
          slider("밝기", "space-bright", LIGHT.min, LIGHT.max, bright, (value) => { bright = value; relight(); }),
          slider("차갑게 — 따뜻하게", "space-warm", "-0.3", "0.3", warm, (value) => { warm = value; relight(); }),
          el("h2", { text: "바닥과 배경" }),
          el("div", { className: "space-swatches" }, Object.entries(FLOORS).map(([key, label]) => swatch(label, () => code.floor[key], (value) => { code.floor[key] = value; })),
            swatch("뒤 배경", () => code.back, (value) => { code.back = value; })),
          el("h2", { text: "가구와 소품 색" }), colors(MAIN_COLORS), more);
      }
      const undo = el("button", { type: "button", className: "ui-link", onClick: () => errorOr(show, async () => {
        const result = await api("/" + product.key, "PATCH", { undo: true, revision: product.revision });
        take(result);
        code = structuredClone(result.code); build(); paint();
        done.textContent = "바로 앞에 저장한 모습으로 되돌렸습니다. 한 번 더 누르면 다시 바뀝니다.";
      }) }, "앞에 저장한 모습으로");
      const reset = el("button", { type: "button", className: "ui-link", onClick: () => { code = structuredClone(saved); build(); paint(); dirty = false; show(""); done.textContent = "저장하지 않은 변경을 지웠습니다."; } }, "지금 고친 것 취소");
      const save = el("button", { type: "submit", className: "btn btn-primary ui-main", text: room ? "저장하고 이 방에 쓰기" : "저장" });
      function take(result) {
        product = { ...ownProduct(result), key: result.id, revision: result.revision, undo: result.has_previous };
        saved = structuredClone(result.code);
        dirty = false;
        undo.hidden = !product.undo;
        changed(data.rooms.filter((row) => row.room_scene === product.id).map((row) => row.room_id));
      }
      undo.hidden = !product.undo;
      const form = el("form", { className: "ui-stack", onSubmit: (event) => {
        event.preventDefault();
        if (!name.value.trim()) { show("공간 이름을 적어 주세요."); name.focus(); return; }
        save.disabled = true;
        void errorOr(show, async () => {
          const result = product.key ? await api("/" + product.key, "PATCH", { name: name.value.trim(), code, revision: product.revision })
            : await api("", "POST", { name: name.value.trim(), code });
          take(result);
          const row = data.rooms.find((item) => item.room_id === room);
          if (row && row.room_scene !== product.id) {
            row.room_scene = (await roomThemes(room, ctx.auth).apply(product, row.room_scene)).room_scene;
            changed([room]);
          }
          done.textContent = row ? `저장하고 ${josa(roomName(room), "이", "가")} 쓰게 했습니다.` : "내 공간에 저장했습니다.";
        }).finally(() => { save.disabled = false; });
      } }, el("div", { className: "field" }, el("label", { for: name.id, text: "공간 이름" }), name), controls,
      el("div", { className: "ui-section" }, el("h2", { text: "자리와 캐릭터" }),
        el("p", { className: "field-hint", text: "자리는 비서가 들어온 순서대로 앉습니다. 얼굴은 비서마다 바꿀 수 있습니다." }),
        ctx.people ? el("button", { type: "button", className: "ui-link", onClick: ctx.people }, "비서 얼굴 바꾸기") : null),
      el("div", { className: "space-save" }, error, done, save, el("div", { className: "ui-links" }, reset, undo)));
      body.classList.add("space-wide", "space-edit");
      const users = data.rooms.filter((row) => row.room_scene === product.id).length;
      body.append(el("div", { className: "space-side" }, el("h1", { tabindex: "-1", text: start ? "미리 보기" : "꾸미기" }),
        el("p", { className: "field-hint", text: official ? `‘${product.name}’ 공간은 그대로 두고, 복사본을 내 공간으로 만듭니다.`
          : users > 1 ? `방 ${users}곳에서 쓰는 공간입니다. 저장하면 모두 바뀝니다.` : "고치는 대로 그림이 바뀝니다. 저장해야 남습니다." }), stage), form);
      if (start) dirty = true;
      build();
      const made = await openStudio(canvas, sceneFromCode(code));
      if (!body.isConnected) { made?.dispose(); return; }
      if (made) {
        studio = made; canvas.hidden = false; flat.hidden = true; paint();
        canvas.addEventListener("webglcontextlost", () => { studio = null; canvas.hidden = true; flat.hidden = false; paint(); }, { once: true });
      }
    }, { onDispose: () => { cancelAnimationFrame(frame); const old = studio; studio = null; old?.dispose(); },
      onBack: () => {
        if (!dirty || warned) return false;
        warned = true;
        tell("저장하지 않은 변경이 있습니다. 한 번 더 뒤로 누르면 버리고 나갑니다.");
        return true;
      } });
  }

  function maker() {
    sheets.openSheet({ title: "내 비서방 만들기", trigger, initialFocus: "h1", buildBody(body) {
      body.append(el("h1", { tabindex: "-1", text: "어떻게 시작할까요?" }), el("div", { className: "ui-rows ui-rows-big" },
        linkRow({ title: "있는 공간 복사하기", sub: "마음에 드는 공간에서 색과 소품만 바꿉니다. 가장 쉽습니다.", dataset: { make: "copy" }, onClick: copyFrom }),
        linkRow({ title: "공간 코드 붙여넣기", sub: "친구나 AI가 준 공간을 가져옵니다.", dataset: { make: "paste" }, onClick: () => paste() }),
        linkRow({ title: "AI 비서에게 부탁하기", sub: "원하는 느낌만 적으면 부탁 문구를 만들어 드립니다.", dataset: { make: "ask" }, onClick: ask }),
        linkRow({ title: "코드를 직접 고치기", sub: "가구 모양까지 바꾸고 싶은 개발자용입니다.", dataset: { make: "source" }, onClick: source })));
    } });
  }
  function copyFrom() {
    page("공간 복사하기", (body, data) => {
      body.append(el("h1", { tabindex: "-1", text: "어떤 공간에서 시작할까요?" }), el("div", { className: "space-grid" },
        [...data.official, ...data.own].map((product) => el("button", { type: "button", className: "space-open space-card", dataset: { copy: product.id }, onClick: async () => {
          const code = await codeOf(product);
          editor("", undefined, { name: [...`내 ${product.name}`].slice(0, SPACE_NAME_MAX).join(""), code });
        } }, picture(product), el("strong", { text: product.name })))));
      body.classList.add("space-wide");
    });
  }
  function paste() {
    sheets.openSheet({ title: "공간 코드 붙여넣기", trigger, initialFocus: "h1", buildBody(body) {
      const [error, tell] = alertLine();
      const text = el("textarea", { id: "space-code", className: "input", rows: "9", spellcheck: "false", autocapitalize: "none", placeholder: "{ 로 시작해 } 로 끝나는 글" });
      body.append(el("h1", { tabindex: "-1", text: "공간 코드를 붙여 넣으세요" }),
        el("form", { className: "ui-stack", onSubmit: (event) => {
          event.preventDefault();
          const result = readPastedSpace(text.value);
          if (result.error) { tell(result.error + " 바뀐 것은 없습니다."); text.focus(); return; }
          tell("");
          editor("", undefined, { name: "가져온 공간", code: result.code });
        } }, el("div", { className: "field" }, el("label", { for: text.id, text: "공간 코드" }), text,
          el("p", { className: "field-hint", text: "색, 숫자, 정해진 이름만 읽습니다. 다른 것이 섞여 있으면 받지 않습니다." })), error,
        el("button", { type: "submit", className: "btn btn-primary ui-main", text: "확인하고 미리 보기" })));
    } });
  }
  function ask() {
    sheets.openSheet({ title: "AI 비서에게 부탁하기", trigger, initialFocus: "h1", async buildBody(body) {
      const wish = el("textarea", { id: "space-wish", className: "input", rows: "3", maxlength: "300", placeholder: "비 오는 날 밤의 조용한 서재" });
      const status = el("p", { className: "field-hint", role: "status" });
      const byHand = el("textarea", { className: "input copy-by-hand", rows: "8", readonly: true, hidden: true, "aria-label": "부탁 문구" });
      body.append(el("h1", { tabindex: "-1", text: "어떤 느낌이 좋으세요?" }),
        el("div", { className: "field" }, el("label", { for: wish.id, text: "원하는 느낌" }), wish),
        el("button", { type: "button", className: "btn btn-primary ui-main", dataset: { copyRequest: "" }, onClick: async () => {
          const text = spaceRequest(wish.value, codeFromTheme("study", await sceneData({ room_scene: "study" })));
          if (await copyText(text)) { status.textContent = "부탁 문구를 복사했습니다. 쓰시는 AI 비서에 붙여 넣고, 돌아온 답을 통째로 복사해 오세요."; byHand.hidden = true; }
          else { byHand.value = text; byHand.hidden = false; byHand.focus(); byHand.select(); status.textContent = "아래 글을 길게 눌러 직접 복사해 주세요."; }
        } }, icon("copy", "icon-sm"), "부탁 문구 복사"), status, byHand,
        el("button", { type: "button", className: "btn", onClick: paste }, "AI가 준 답 붙여넣기"));
    } });
  }
  function source() {
    sheets.openSheet({ title: "코드를 직접 고치기", trigger, initialFocus: "h1", buildBody(body) {
      body.append(el("h1", { tabindex: "-1", text: "원본 코드로 시작하기" }),
        el("p", { text: "우편함은 누구나 고쳐 쓸 수 있는 공개 코드(MIT)입니다. 가구 모양과 자리 배치는 여기서만 바꿀 수 있고, 고친 것은 내가 따로 설치한 우편함에서만 보입니다." }),
        el("a", { className: "btn btn-primary ui-main", href: SOURCE, target: "_blank", rel: "noopener noreferrer", text: "공개 원본 코드 열기" }),
        el("p", { className: "copy-by-hand", text: SOURCE }),
        el("ol", { className: "ui-steps" },
          el("li", null, el("span", { text: "원본을 내 계정으로 복사(Fork)하고 컴퓨터에 내려받습니다." })),
          el("li", null, el("span", { text: "README의 ‘로컬 설치와 확인’ 순서대로 내 컴퓨터에서 켭니다." })),
          el("li", null, el("span", { text: "public/space 폴더에서 고칩니다. model.js가 가구 모양, layout.js가 자리, themes 폴더가 색입니다." }))),
        el("p", { className: "field-hint", text: "색과 소품만 바꾸려면 코드 없이 ‘있는 공간 복사하기’로 충분합니다." }));
    } });
  }
  gallery();
}
