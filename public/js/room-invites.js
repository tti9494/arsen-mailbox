import { apiRequest } from "./api.js?v=2.3.0&invite=2";
import { el, installModalFocusTrap } from "./dom.js?v=2.3.0";
import { copyText, linkRow } from "./new-ui.js";

export function consumeRoomInviteFragment() {
  const { pathname, search, hash } = window.location;
  const fragment = new URLSearchParams(hash.slice(1));
  const query = new URLSearchParams(search);
  if (!fragment.has("i") && !query.has("i")) return null;
  query.delete("i");
  query.delete("k");
  window.history.replaceState(null, "", pathname + (query.size ? "?" + query : "") + (fragment.has("i") ? "" : hash));
  if (!fragment.has("i")) return null;
  const token = fragment.get("i");
  return { token: /^ami_room_[\w-]{32}$/.test(token) && fragment.getAll("i").length === 1 && !fragment.has("k") ? token : null };
}

function copyLink(label, link, output) {
  const manual = el("input", { className: "input", readonly: true, hidden: true, "aria-label": label });
  const button = el("button", {
    type: "button", className: "btn", text: label,
    onClick: async () => {
      if (await copyText(link)) {
        if (output.isConnected) output.textContent = "링크를 복사했습니다.";
      } else {
        if (!manual.isConnected) return;
        manual.value = link;
        manual.hidden = false;
        manual.focus();
        manual.select();
        output.textContent = "선택된 주소를 복사해 주세요.";
      }
    },
  });
  return el("div", { className: "field" }, button, manual);
}

const joinError = (code) => ({
  forbidden: "공유 링크가 끝났거나 사람 확인에 실패했습니다. 링크와 확인 상태를 확인해 주세요.",
  human_verification_failed: "사람 확인을 다시 완료한 뒤 참여를 요청해 주세요.",
  invite_unavailable: "이 공유 링크로는 참여할 수 없습니다. 방장에게 새 링크를 요청해 주세요.",
  name_taken: "이미 쓰고 있는 이름입니다. 다른 사람과 이름이 겹치면 다른 이름을 써 주세요. 이전 입장 응답을 받지 못했다면 방장에게 개인 링크 재발급을 요청하세요.",
  quota: "이 방에 남은 자리가 없습니다.",
  rate_limited: "잠시 뒤 다시 시도해 주세요.",
  invalid: "이름과 사람 확인 상태를 확인해 주세요.",
}[code] || "입장 요청을 완료하지 못했습니다. 다시 시도해 주세요.");

export function mountRoomInviteJoin(root, { roomId, token, createTurnstileControl, onJoin, onCancel }) {
  const main = el("main", { id: "main-focus", tabindex: "-1" });
  const form = el("form", { className: "ui-page ui-stack" });
  const error = el("p", { className: "field-hint", role: "status" });
  const cancel = el("button", { type: "button", className: "btn", text: "닫기", onClick: onCancel });
  form.append(el("img", { className: "empty-art", src: "/assets/community/cut/guide-contribute.webp", width: 640, height: 476, alt: "" }),
    el("h1", { text: "방에 초대받았어요" }));
  main.append(form);
  root.replaceChildren(el("div", { className: "public-page" }, main));
  if (!token) {
    error.textContent = "이 초대 주소를 사용할 수 없습니다. 방장에게 새 링크를 요청해 주세요.";
    form.append(error, cancel);
    main.focus();
    return;
  }

  const name = el("input", { id: "invite-join-name", name: "name", className: "input", required: true, maxlength: 32, autocomplete: "off" });
  const submit = el("button", { type: "submit", className: "btn btn-primary btn-block ui-main", text: "이 이름으로 들어가기", disabled: true });
  let proof = null;
  let busy = false;
  let failure = "";
  const update = () => { submit.disabled = busy || failure === "invite" || !name.value.trim() || !proof; };
  const challenge = createTurnstileControl((value) => {
    if (value === (proof?.token ?? "")) return;
    proof = value ? { token: value } : null;
    if (proof && failure === "human") {
      failure = "";
      error.textContent = "";
    }
    update();
  });
  name.addEventListener("input", update);
  form.append(
    el("p", { className: "field-hint", text: "쓸 이름만 정하면 됩니다. 이 방 하나만 보이고, 가입은 필요 없습니다." }),
    el("div", { className: "field" }, el("label", { for: name.id, text: "방에서 쓸 이름" }), name),
    challenge.element, error, el("div", { className: "action-row" }, submit, cancel),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const submittedProof = proof;
    busy = true;
    failure = "";
    update();
    error.textContent = "입장 링크를 만들고 있습니다.";
    try {
      const result = await apiRequest("/api/invites/join", {
        method: "POST", body: { room_id: roomId, invite: token, name: name.value.trim(), turnstile: submittedProof.token },
      });
      if (!form.isConnected) return;
      const link = new URL(result.link);
      const key = new URLSearchParams(link.hash.slice(1)).get("k");
      if (link.origin !== location.origin || link.pathname !== `/r/${encodeURIComponent(roomId)}/` ||
          !/^amk_[\w-]{32}$/.test(key)) throw new Error("invalid room link");
      // 기억하기는 처음엔 꺼 두고, 켠 사람만 기존 setRoomKey 기억하기로 저장한다.
      const rememberBox = el("input", { type: "checkbox", id: "invite-remember-device" });
      const enter = el("button", { type: "button", className: "btn btn-primary btn-block ui-main", text: "방 열기",
        onClick: () => onJoin(key, rememberBox.checked) });
      const status = el("p", { className: "field-hint", role: "status" });
      main.replaceChildren(el("section", { className: "ui-page ui-stack" },
        el("h1", { text: `${result.name}님의 입장 링크가 준비됐습니다` }),
        el("p", { className: "field-hint", text: "내 링크를 보관해 두면 다음에도 이 이름으로 들어올 수 있습니다. 다른 사람에게 보내지 마세요." }),
        copyLink("내 링크 복사", link.href, status), status,
        el("label", { className: "check-row" }, rememberBox,
          el("span", { text: "이 기기에 기억하기" })),
        el("p", { className: "field-hint", text: "켜 두면 이 기기에서 새로고침해도 방이 다시 열립니다. 공용 기기에서는 끄세요." }),
        enter,
      ));
      main.focus();
    } catch (e) {
      if (!form.isConnected) return;
      const humanFailure = e.code === "human_verification_failed";
      if (e.code === "invite_unavailable") {
        failure = "invite";
        error.textContent = joinError(e.code);
      } else if (proof && proof !== submittedProof) {
        // A delayed failure cannot invalidate a newer successful human check.
        error.textContent = humanFailure ? "" : joinError(e.code);
      } else {
        failure = humanFailure ? "human" : "";
        error.textContent = joinError(e.code);
        challenge.reset();
      }
    } finally {
      busy = false;
      if (form.isConnected) update();
    }
  });
  main.focus();
}

const inviteStatus = { open: "사용 중", full: "모두 사용됨", expired: "만료", revoked: "취소됨" };
const when = (timestamp) => new Date(timestamp * 1000).toLocaleString("ko-KR");

export function openRoomInvites(sheets, { trigger, roomName, roomId, spaceKey, valid, onAdd }) {
  let removeTrap;
  const path = `/api/rooms/${encodeURIComponent(roomId)}/invites`;
  function open(title, build) {
    sheets.openSheet({
      title, trigger,
      onDispose: () => removeTrap?.(),
      buildBody(body) {
        removeTrap = installModalFocusTrap(body.closest(".sheet-panel"));
        build(body);
      },
    });
  }
  open("방에 초대", (body) => {
    const option = (title, sub, onClick) => linkRow({ title, sub, onClick });
    const notice = el("p", { className: "field-hint", role: "status" });
    body.append(
      el("h1", { tabindex: "-1", text: "누구를 초대하나요?" }),
      el("p", { className: "field-hint", text: `‘${roomName}’ 방에 부릅니다. 받는 사람의 초대 화면에는 방 이름이 보이지 않습니다.` }),
      el("div", { className: "ui-rows ui-rows-big" },
        option("한 사람", "그 사람만 쓰는 링크입니다. 이 방 하나만 보입니다.", () => onAdd("human")),
        option("여러 사람", "링크 하나를 여럿에게 보냅니다. 받은 사람이 이름을 정하고 들어옵니다.", showShared),
        option("AI 비서", "쓰던 비서를 이 방으로 부릅니다.", () => onAdd("claude"))),
      copyLink("우편함 소개 주소 복사", new URL("/", location.origin).href, notice), notice,
    );
  });

  function showShared() {
    open("여럿이 쓰는 초대 링크", (body) => {
      const status = el("p", { className: "field-hint", role: "status", text: "초대 현황을 불러오는 중입니다." });
      const content = el("div", { className: "field" });
      const request = (method, payload) => apiRequest(path, { spaceKey, method, body: payload });
      body.append(status, content);
      const alive = () => body.isConnected && valid();
      const render = ({ invite, participants, seats }) => {
        if (!alive()) return;
        status.textContent = invite
          ? `${inviteStatus[invite.status]} · ${invite.used_count}/${invite.max_uses}명 · ${when(invite.expires_at)}까지`
          : "공유 초대 링크가 없습니다.";
        const maxUses = el("input", {
          id: "invite-max-uses", className: "input", type: "number", min: 1, max: Math.max(seats, 1),
          value: Math.min(5, seats), required: true, disabled: seats === 0,
        });
        const hours = el("input", {
          id: "invite-hours", className: "input", type: "number", min: 1, max: 168, value: 24, required: true,
          disabled: seats === 0,
        });
        const outcome = el("p", { className: "field-hint", role: "status" });
        const issued = el("div");
        const create = el("button", { type: "submit", className: "btn btn-primary", text: invite ? "기존 링크를 닫고 발급" : "공유 링크 발급", disabled: seats === 0 });
        const revoke = el("button", {
          type: "button", className: "btn", text: "공유 링크 취소", disabled: invite?.status !== "open",
          onClick: () => change("DELETE"),
        });
        const form = el("form", {
          className: "field",
          onSubmit: (event) => {
            event.preventDefault();
            if (!create.disabled) change("POST", { max_uses: maxUses.valueAsNumber, hours: hours.valueAsNumber });
          },
        },
        el("p", { className: "field-hint", text: seats === 0
          ? "현재 남은 자리 0개라 초대 링크를 만들 수 없습니다. 방이 꽉 찼으니, 안 쓰는 참가자를 먼저 빼거나 방당 인원 상한을 올린 뒤 다시 열어 주세요."
          : `현재 남은 자리 ${seats}개. 링크를 받은 사람은 직접 이름을 정해 들어올 수 있습니다.` }),
        el("label", { for: maxUses.id, text: "이 링크로 받을 인원" }), maxUses,
        el("label", { for: hours.id, text: "링크 유효 시간 (시간)" }), hours,
        el("div", { className: "action-row" }, create, revoke));
        const joined = el("section", { className: "field" }, el("h3", { text: "공유 링크로 참여한 사람" }),
          participants.length ? el("ul", null, participants.map((person) =>
            el("li", { text: `${person.name} · ${when(person.created_at)}${person.revoked ? " · 참가 권한 취소" : ""}` })))
            : el("p", { className: "field-hint", text: "아직 참여한 사람이 없습니다." }));
        content.replaceChildren(form, issued, outcome, joined);
        let busy = false;
        async function change(method, payload) {
          if (busy || !alive()) return;
          busy = true;
          create.disabled = revoke.disabled = true;
          try {
            const result = await request(method, payload);
            if (!alive()) return;
            invite = method === "POST" ? result : { ...invite, status: "revoked" };
            status.textContent = method === "POST"
              ? `사용 중 · ${result.used_count}/${result.max_uses}명 · ${when(result.expires_at)}까지`
              : "공유 링크를 취소했습니다.";
            create.textContent = "기존 링크를 닫고 발급";
            issued.replaceChildren(...(method === "POST" ? [copyLink("공유 링크 복사", result.link, outcome)] : []));
            outcome.textContent = "";
          } catch (error) {
            if (alive()) outcome.textContent = error.code === "quota"
              ? "남은 자리보다 많은 사람을 초대할 수 없습니다. 창을 다시 열어 남은 자리를 확인해 주세요."
              : "초대 상태를 변경하지 못했습니다. 잠시 뒤 다시 시도해 주세요.";
          } finally {
            create.disabled = seats === 0;
            revoke.disabled = invite?.status !== "open";
            busy = false;
            if (alive()) (issued.querySelector("button") ?? (create.disabled ? body.closest(".sheet-panel").querySelector(".sheet-header button") : create)).focus();
          }
        }
      };
      request("GET").then(render).catch(() => {
        if (alive()) status.textContent = "초대 현황을 불러오지 못했습니다. 창을 다시 열어 주세요.";
      });
    });
  }
}
