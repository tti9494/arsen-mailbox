// 프로필 바꾸기: 이름, 캐릭터, 사진(자르기). 서버의 기존 이름·얼굴 저장 길만 쓴다.
import { errorMessage, kindMeta, validateNameInput } from "./constants.js?v=2.3.0";
import { buildAvatar, el, icon } from "./dom.js?v=2.3.0";
import { AVATAR_PRESETS, avatarCanvas, encodeAvatar, openAvatarImage } from "./participant-avatar.js?v=2.3.0";

const VIEW = 240;

function cropper(bitmap) {
  const canvas = el("canvas", { className: "crop-view", width: VIEW, height: VIEW, tabindex: "0", role: "img",
    "aria-label": "사진 자리 맞추기. 끌거나 방향키로 옮기고, 아래 막대로 키웁니다." });
  const ctx = canvas.getContext("2d");
  const zoom = el("input", { type: "range", min: "1", max: "4", step: "0.05", value: "1", id: "avatar-zoom" });
  let x = 0.5, y = 0.5, last = null;
  function frame(target, size) {
    const side = Math.min(bitmap.width, bitmap.height) / Number(zoom.value);
    x = Math.min(1 - side / bitmap.width / 2, Math.max(side / bitmap.width / 2, x));
    y = Math.min(1 - side / bitmap.height / 2, Math.max(side / bitmap.height / 2, y));
    target.fillStyle = "#ffffff";
    target.fillRect(0, 0, size, size);
    target.imageSmoothingQuality = "high";
    target.drawImage(bitmap, x * bitmap.width - side / 2, y * bitmap.height - side / 2, side, side, 0, 0, size, size);
  }
  const draw = () => frame(ctx, VIEW);
  function move(dx, dy) {
    const side = Math.min(bitmap.width, bitmap.height) / Number(zoom.value);
    x -= dx * side / bitmap.width;
    y -= dy * side / bitmap.height;
    draw();
  }
  canvas.addEventListener("pointerdown", (e) => { canvas.setPointerCapture(e.pointerId); last = [e.clientX, e.clientY]; });
  canvas.addEventListener("pointermove", (e) => {
    if (!last) return;
    const size = canvas.getBoundingClientRect().width || VIEW;
    move((e.clientX - last[0]) / size, (e.clientY - last[1]) / size);
    last = [e.clientX, e.clientY];
  });
  canvas.addEventListener("lostpointercapture", () => { last = null; });
  canvas.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: [0.05, 0], ArrowRight: [-0.05, 0], ArrowUp: [0, 0.05], ArrowDown: [0, -0.05] }[e.key];
    if (!step) return;
    e.preventDefault();
    move(...step);
  });
  zoom.addEventListener("input", draw);
  draw();
  return {
    element: el("div", { className: "crop-box" }, canvas, el("label", { for: zoom.id, text: "크기" }), zoom,
      el("p", { className: "field-hint", text: "동그라미 안이 얼굴로 보입니다. 끌어서 자리를 맞추세요." })),
    encode() {
      const small = avatarCanvas();
      frame(small.ctx, 96);
      return encodeAvatar(small.canvas);
    },
  };
}

export function openProfileSheet(sheets, { participant, trigger, onUpdate, onAfterChange }) {
  const assistant = participant.kind === "assistant" && !participant.is_owner;
  let bitmap;
  sheets.openSheet({
    title: "프로필 바꾸기", trigger, initialFocus: "h1",
    onDispose: () => bitmap?.close(),
    buildBody(body, close) {
      let choice = "keep", crop = null, opening = 0;
      const status = el("p", { className: "composer-feedback", role: "alert", hidden: true });
      const say = (text) => { status.textContent = text; status.hidden = !text; };
      const name = el("input", { id: "member-rename-input", className: "input", maxlength: "32", value: participant.name, autocomplete: "off" });
      const stage = el("div", { className: "face-stage" });
      const show = (profile) => stage.replaceChildren(
        buildAvatar(participant.name, kindMeta(participant).id, "avatar-xl", profile));
      const faces = el("div", { className: "face-grid", role: "group", "aria-label": "캐릭터" });
      const mark = () => {
        for (const node of faces.children) node.setAttribute("aria-pressed", String(node.dataset.face === choice));
      };
      function pick(next) {
        opening += 1;
        choice = next;
        crop = null;
        file.value = "";
        say("");
        mark();
        show(next === "keep" ? participant : { avatar_preset: next === "default" ? null : next });
      }
      const face = (id, label, profile, kind) => el("button", { type: "button", className: "face-pick", dataset: { face: id },
        onClick: () => pick(id) }, buildAvatar(label, kind, "", profile), el("span", { text: label }));
      const custom = participant.avatarUrl || participant.avatar_preset;
      faces.append(...[
        custom ? face("keep", "지금 얼굴", participant, kindMeta(participant).id) : null,
        face("default", "기본 얼굴", null, kindMeta(participant).id),
        ...AVATAR_PRESETS.filter((id) => assistant ? id !== participant.ai_type : true)
          .map((id) => face(id, kindMeta({ kind: "assistant", ai_type: id }).label, { avatar_preset: id }, id)),
      ].filter(Boolean));
      const file = el("input", { id: "member-avatar-file", type: "file", className: "visually-hidden", tabindex: "-1",
        accept: "image/png,image/jpeg,image/webp", "aria-hidden": "true", onChange: async () => {
          const picked = file.files?.[0];
          if (!picked) return;
          const turn = ++opening;
          say("");
          try {
            const next = await openAvatarImage(picked);
            if (turn !== opening || !body.isConnected) return next.close();
            bitmap?.close();
            bitmap = next;
            crop = cropper(bitmap);
            choice = "photo";
            mark();
            stage.replaceChildren(crop.element);
            crop.element.querySelector("canvas").focus({ preventScroll: true });
          } catch (error) { if (turn === opening) say(error.message); }
        } });
      const save = el("button", { type: "submit", className: "btn btn-primary btn-block", text: "저장" });
      const form = el("form", { className: "ui-stack", onSubmit: async (event) => {
        event.preventDefault();
        const wrong = validateNameInput(name.value);
        if (wrong) { say(wrong); name.focus(); return; }
        save.disabled = true;
        try {
          const changes = { name: name.value.trim() };
          if (crop) changes.avatar_webp = await crop.encode();
          else if (choice !== "keep") changes.avatar_preset = choice === "default" ? null : choice;
          await onUpdate(participant.participant_id, changes);
          close();
          void onAfterChange?.();
        } catch (error) {
          say(error?.code ? errorMessage(error) : error.message);
        } finally { save.disabled = false; }
      } },
      el("div", { className: "field" }, el("label", { for: name.id, text: assistant ? "방에서 부를 이름" : "보이는 이름" }), name,
        assistant ? el("p", { className: "field-hint", text: "다음부터 @새 이름으로 부릅니다. 열쇠와 연결은 그대로입니다." }) : null),
      participant.revoked ? null : [
        stage,
        el("button", { type: "button", className: "btn btn-block", onClick: () => file.click() }, icon("camera", "icon-sm"), "내 사진 고르기"),
        file,
        el("p", { className: "field-hint", text: "2MB 이하 PNG, JPEG, WebP. 사진 속 위치 정보는 저장하지 않습니다." }),
        el("h2", { text: "캐릭터로 하기" }), faces,
      ], status, save);
      body.append(el("h1", { tabindex: "-1", text: `${participant.displayName ?? participant.name}의 프로필` }), form);
      choice = custom ? "keep" : "default";
      mark();
      show(participant);
      if (!custom) choice = "keep";
    },
  });
}
