import { el } from "./dom.js";
import { errorMessage, validateNameInput } from "./constants.js?v=2.3.0";

const expiryLabel = timestamp => new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" })
  .format(new Date(timestamp * 1000));

export function takeRoomGiftFragment() {
  const url = new URL(window.location.href);
  const params = new URLSearchParams(url.hash.slice(1));
  if (!params.has("gift")) return null;
  const token = /^\/app\/?$/.test(url.pathname) && params.size === 1 ? params.get("gift") : null;
  params.delete("gift");
  url.hash = params.toString();
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  return /^amg_[\w-]{32}$/.test(token ?? "") ? token : null;
}

export function openRoomGiftOutbox(sheets, { trigger, loadTemplates, list, create, cancel }) {
  let clearLink = () => {};
  sheets.openSheet({ title: "방 선물", trigger, onDispose: () => clearLink(), buildBody: body => {
    const name = el("input", { className: "input", id: "gift-room-name", maxlength: 32, autocomplete: "off", value: "함께 쓰는 방" });
    const template = el("select", { className: "input", id: "gift-room-template", disabled: true },
      el("option", { value: "" }, "빈 방"));
    const preview = el("p", { className: "field-hint" });
    const status = el("p", { className: "field-hint", role: "status" });
    const active = el("div", { className: "doc-list", "aria-label": "보낸 선물" });
    const result = el("div", { className: "doc-list", "aria-label": "선물 발급 결과" });
    let templates = [], generation = 0;
    template.addEventListener("change", () => {
      const item = templates.find(entry => entry.id === template.value);
      preview.textContent = item ? item.roles.join(" · ") : "";
    });
    const refresh = async () => {
      const request = ++generation;
      try {
        const { gifts } = await list();
        if (!active.isConnected || request !== generation) return;
        active.replaceChildren();
        for (const gift of gifts) {
          let confirm = false;
          const button = el("button", { className: "btn", type: "button", onClick: async () => {
            if (!confirm) {
              confirm = true;
              button.textContent = "취소 확인";
              return;
            }
            button.disabled = true;
            try {
              await cancel(gift.id);
              if (result.dataset.giftId === gift.id) clearLink();
              status.textContent = "선물 링크를 취소했습니다.";
              await refresh();
              if (active.isConnected && document.activeElement === document.body && !submit.disabled) submit.focus({ preventScroll: true });
            } catch (error) {
              status.textContent = error?.code === "gift_consumed" ? "받는 분이 이미 수락했습니다." : errorMessage(error);
              confirm = false;
              button.textContent = "링크 취소";
              button.disabled = false;
              await refresh();
            }
          } }, "링크 취소");
          active.append(el("div", { className: "field" }, el("strong", {}, gift.room_name),
            el("p", { className: "field-hint", text: expiryLabel(gift.expires_at) + "까지" }), button));
        }
        if (!gifts.length) active.append(el("p", { className: "field-hint", text: "수락을 기다리는 선물이 없습니다." }));
      } catch (err) {
        if (active.isConnected && request === generation) status.textContent = errorMessage(err);
      }
    };
    loadTemplates().then(data => {
      if (!template.isConnected) return;
      templates = data.templates;
      for (const item of templates) template.append(el("option", { value: item.id }, item.label));
      template.disabled = false;
    }).catch(() => { if (preview.isConnected) preview.textContent = "템플릿을 불러오지 못했습니다. 빈 방을 선물할 수 있습니다."; });
    const submit = el("button", { className: "btn btn-primary", type: "submit" }, "선물 링크 만들기");
    const form = el("form", { className: "doc-list", onSubmit: async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const error = validateNameInput(name.value);
      if (error) { status.textContent = error; return; }
      status.textContent = "";
      submit.disabled = true;
      try {
        const gift = await create({ name: name.value.trim(), ...(template.value ? { template_id: template.value } : {}) });
        if (!result.isConnected) return;
        clearLink();
        result.dataset.giftId = gift.id;
        const link = el("textarea", { className: "input", hidden: true, readonly: true, rows: 2, "aria-label": "방 선물 링크" });
        link.value = gift.gift_link;
        const copy = el("button", { className: "btn btn-secondary", type: "button", onClick: async () => {
          try {
            await navigator.clipboard.writeText(link.value);
            status.textContent = "선물 링크를 복사했습니다.";
          } catch {
            link.hidden = false;
            link.focus();
            link.select();
            status.textContent = "선택한 링크를 복사해 주세요.";
          }
        } }, "링크 복사");
        result.replaceChildren(el("p", { className: "field-hint", text: "받는 분에게만 링크를 보내세요. " +
          expiryLabel(gift.expires_at) + "까지 한 공간에서 받을 수 있습니다." }), copy, link);
        clearLink = () => {
          link.value = "";
          delete result.dataset.giftId;
          result.replaceChildren();
        };
        copy.focus({ preventScroll: true });
      } catch (err) {
        status.textContent = err?.code === "quota" ? "수락을 기다리는 선물은 최대 3개까지 보낼 수 있습니다." : errorMessage(err);
      } finally {
        submit.disabled = false;
        void refresh();
      }
    } },
    el("label", { className: "field" }, el("span", { className: "field-label" }, "선물할 방 이름"), name),
    el("label", { className: "field" }, el("span", { className: "field-label" }, "방 목적"), template),
    preview, submit);
    body.append(el("p", { className: "field-hint", text: "수락하면 받는 분의 공간에 새 방이 생깁니다. 템플릿의 역할과 시작 글을 함께 준비합니다." }),
      form, result, status, el("h3", {}, "수락 대기"), active);
    void refresh();
  } });
}

export function openIncomingRoomGift(sheets, { spaceName, preview, accept, openRoom }) {
  sheets.openSheet({ title: "받은 방 선물", buildBody: (body, close) => {
    const status = el("p", { className: "field-hint", role: "status" });
    const content = el("div", { className: "doc-list" });
    const retry = el("button", { className: "btn", type: "button", hidden: true, onClick: () => void load() }, "다시 확인");
    const errorText = err => err?.code === "not_found" ? "만료되었거나 취소됐거나 이미 받은 선물입니다." :
      err?.code === "quota" ? "내 공간의 방 또는 참가자 상한을 확인한 뒤 다시 시도해 주세요." : errorMessage(err);
    const received = id => {
      const next = el("button", { className: "btn btn-primary", type: "button", onClick: () => {
        close();
        void openRoom(id);
      } }, "받은 방 열기");
      content.replaceChildren(el("p", {}, "내 공간에 방을 추가했습니다."), next);
      status.textContent = "";
      next.focus({ preventScroll: true });
    };
    async function load() {
      retry.hidden = true;
      status.textContent = "선물을 확인하는 중…";
      try {
        const gift = await preview();
        if (!content.isConnected) return;
        if (gift.state === "accepted") { received(gift.room_id); return; }
        const consent = el("input", { type: "checkbox" });
        const submit = el("button", { type: "submit", className: "btn btn-primary", disabled: true }, "내 공간에 받기");
        consent.addEventListener("change", () => { submit.disabled = !consent.checked; });
        const form = el("form", { className: "doc-list", onSubmit: async event => {
          event.preventDefault();
          if (submit.disabled || !consent.checked) return;
          consent.disabled = submit.disabled = true;
          status.textContent = "방을 추가하는 중…";
          try {
            const result = await accept();
            if (content.isConnected) received(result.room_id);
          } catch (err) {
            if (!content.isConnected) return;
            status.textContent = errorText(err);
            consent.disabled = false;
            submit.disabled = false;
            if (document.activeElement === document.body) submit.focus({ preventScroll: true });
          }
        } },
        el("label", {}, consent, spaceName ? " 이 새 방을 ‘" + spaceName + "’ 공간에 추가합니다." :
          " 이 새 방을 현재 열린 내 공간에 추가합니다."),
        submit);
        status.textContent = "";
        content.replaceChildren(el("h3", {}, gift.room_name),
          el("p", { className: "field-hint", text: [gift.template ?? "빈 방", ...gift.roles].join(" · ") }),
          el("p", { className: "field-hint", text: expiryLabel(gift.expires_at) + "까지 받을 수 있습니다." }),
          form);
      } catch (err) {
        if (!content.isConnected) return;
        status.textContent = errorText(err);
        retry.hidden = err?.code === "not_found";
      }
    }
    body.append(content, status, retry);
    void load();
  } });
}
