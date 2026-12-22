import { attachmentNotice, screenNames, sensitive, keyWarning, imageControl } from "./feedback-context.js?v=feedback-2";
import { BRAND_NAME, errorMessage } from "./constants.js?v=2.3.0";
import { buildHeaderThemeSwitch, el } from "./dom.js?v=2.3.0";

import { feedbackInboxPanel, feedbackRequest, feedbackTypes as types, feedbackWrite } from "./feedback-inbox.js?v=feedback-2";
// The mailbox router removes the query before rendering. Keep only a known screen name.
const originScreen = screenNames.has(new URLSearchParams(location.search).get("from")) ? new URLSearchParams(location.search).get("from") : "other";
// The prompt library sends a fixed entry type and card id. They are read before the router clears the query,
// validated against fixed patterns, and only prefill the form. The return link has one fixed destination.
const entryQuery = new URLSearchParams(location.search);
const entryFromPrompts = originScreen === "prompts";
const entryType = location.pathname === "/feedback" && screenNames.has(entryQuery.get("from")) && ["bug", "suggestion"].includes(entryQuery.get("type")) ? entryQuery.get("type") : "";
const entryCard = entryFromPrompts && /^[a-z0-9][a-z0-9-]{0,63}$/.test(entryQuery.get("id") ?? "") ? entryQuery.get("id") : "";
const promptsReturn = entryFromPrompts ? "https://arsen-ai.com/prompts/" + (entryCard ? "#" + entryCard : "") : "";
const options = (values) => Object.entries(values).map(([value, text]) => el("option", { value, text }));
const field = (label, input) => el("div", { className: "field" },
  el("label", { className: "field-label", for: input.id, text: label }), input);
const liveStatus = () => el("p", { className: "field-hint", role: "status", "aria-live": "polite" });
const notice = (node, text, failed = false) => {
  node.className = failed ? "composer-feedback" : "field-hint";
  node.textContent = text;
};
const formError = (err) => ({
  forbidden: "사람 확인이 완료되지 않았습니다. 다시 확인한 뒤 보내 주세요.",
  text_missing: "내용을 입력해 주세요.",
  text_invalid: "입력에 사용할 수 없는 문자가 있습니다.",
  text_too_long: "입력 길이를 줄여 주세요.",
  text_sensitive: keyWarning,
  feedback_unavailable: "지금은 접수할 수 없습니다. 잠시 뒤 다시 보내 주세요.",
  offline: "인터넷에 연결한 뒤 다시 보내 주세요.",
})[err.code] ?? (err.code ? errorMessage(err) : err.message);

export function feedbackLink(newTab = false) {
  return el("a", {
    className: "btn", href: "/feedback", text: "버그·제안",
    ...(newTab ? { target: "_blank", rel: "noopener noreferrer", "aria-label": "버그·제안 (새 탭)" } : {}),
  });
}

function submissionForm(createTurnstileControl, auth, onSuccess) {
  const type = el("select", { id: "feedback-type", className: "input", required: true },
    el("option", { value: "", text: "유형 선택" }), ...options(types));
  const content = el("textarea", { id: "feedback-content", className: "input", rows: 5, maxlength: 4000, required: true });
  const steps = el("textarea", { id: "feedback-steps", className: "input", rows: 3, maxlength: 1500 });
  const device = el("input", { id: "feedback-device", className: "input", maxlength: 160, autocomplete: "off" });
  const screen = auth.spaceKey || auth.participantKey || !location.pathname.startsWith("/feedback") ? "mailbox" : originScreen;
  if (entryType) type.value = entryType;
  if (entryCard) content.value = "고정 ID: " + entryCard + "\n비서: \n결과 요약: ";
  const attachment = document.querySelector('meta[name="feedback-attachments"]')?.content === "on" ? imageControl() : null;
  const result = liveStatus();
  const submit = el("button", { className: "btn btn-primary", type: "submit", disabled: true }, "제보 보내기");
  let token = "", busy = false;
  const controls = [type, content, steps, device, ...(attachment ? [attachment.file, attachment.remove] : [])];
  const humanCheck = createTurnstileControl((value) => {
    token = value;
    submit.disabled = busy || !token;
  });
  return el("form", {
    className: "doc-list",
    onSubmit: async (event) => {
      event.preventDefault();
      if (busy || !token) return;
      if (!content.value.trim()) {
        notice(result, "내용을 입력해 주세요.", true);
        content.focus();
        return;
      }
      const invalid = [content, steps, device].find(input => sensitive(input.value));
      if (invalid) { notice(result, keyWarning, true); invalid.focus(); return; }
      const fields = { screen, image_base64:attachment?.data(), type: type.value, content: content.value, steps: steps.value, device: device.value };
      busy = submit.disabled = true;
      for (const input of controls) input.disabled = true;
      notice(result, "제보를 보내는 중입니다.");
      try {
        const form = event.currentTarget;
        const receipt = await feedbackWrite([auth.spaceKey ?? auth.participantKey ?? "public", "new"], fields, submission_id =>
          feedbackRequest(auth, "", { method: "POST", body: { ...fields, submission_id, turnstile: token } }, true));
        form?.reset();
        attachment?.clear();
        const status = Number.isSafeInteger(receipt?.id) ? "제보 #" + receipt.id + " 접수되었습니다." : "접수되었습니다.";
        const omission = attachmentNotice(receipt?.attachment?.reason);
        const message = status + (omission ? " " + omission : "");
        onSuccess(message);
        notice(result, message + " ");
        result.append(el("a", {href:"#feedback-inbox", text:"내 제보에서 답 보기"}));
      } catch (err) {
        notice(result, err.status === 429 ? (err.retryAfter || 60) + "초 후 다시 보내 주세요." : formError(err), true);
      } finally {
        busy = false;
        for (const input of controls) input.disabled = false;
        humanCheck.reset();
      }
    },
  },
  field("유형 (필수)", type), field("무엇이 · 내용 (필수)", content),
  el("p", {className:"field-hint",text:"비밀번호·API 키·인증코드 금지"}),
  el("p", {text:"어디서 · " + screenNames.get(screen)}), field("세부 위치·재현 순서 (선택)", steps),
  field("기기·브라우저 (선택)", device), attachment?.element ?? el("p", {className:"field-hint",text:"현재 스크린샷 첨부는 일시 중지되어 있습니다. 글로 제보할 수 있습니다."}),
  el("p", {className:"field-hint"}, "접수와 답변을 위해 작성한 내용과 선택한 이미지를 운영자 대장에 보관합니다. 대화의 30일 자동 삭제 규칙은 적용되지 않습니다. ", el("a", {href:"/help.html#privacy",target:"_blank",rel:"noopener noreferrer",text:"개인정보 처리 안내 (새 창)"})),
  el("label", {className:"check-row"}, el("input",{type:"checkbox",required:true}),"제보 내용 보관에 동의합니다."), humanCheck.element, submit, result);
}

function feedbackHints() { return [
el("p", { className: "field-hint", text: "답변은 제보한 브라우저에서 확인할 수 있습니다. 공간에서 보낸 제보는 같은 공간으로 들어와 확인하세요. 열쇠·코드·신분증·연락처·대화 원문은 입력하지 마세요." }),
    el("p", { className: "field-hint", text: "열쇠와 복구 코드를 모두 잃은 경우 유형에서 ‘제안’을 선택하세요. 문의만으로 삭제가 예약되지는 않습니다." })
]; }

export function feedbackPanel(createTurnstileControl, auth = {}, notify) {
  const inbox = feedbackInboxPanel(auth, notify);
  return el("div", { className: "doc-list" }, feedbackHints(),
    submissionForm(createTurnstileControl, auth, inbox.refresh), inbox.section);
}

function standaloneFeedback(createTurnstileControl) {
  const style = el("link", {rel:"stylesheet", href:"/css/feedback-dialog.css"});
  document.head.append(style);
  const inbox = feedbackInboxPanel({});
  const open = el("button", {type:"button", className:"btn btn-primary", text:"제보 작성"});
  const status = liveStatus();
  const toast = el("div", {className:"feedback-toast",hidden:true});
  let timer;
  function showToast(text,failed=false) {
    clearTimeout(timer);
    const dismiss=el("button",{type:"button",className:"btn",text:"닫기",onClick:()=>{toast.hidden=true;}});
    toast.replaceChildren(el("span",{text}),...(failed?[dismiss]:[]));
    toast.hidden=false;
    if (!failed) timer=setTimeout(()=>{toast.hidden=true;},3000);
  }
  const discard = el("div", {hidden:true, role:"group", "aria-label":"작성 중인 제보"},
    el("p", {text:"작성 중인 제보를 지울까요?"}));
  const keep = el("button", {type:"button",className:"btn",text:"계속 작성"});
  const clear = el("button", {type:"button",className:"btn",text:"내용 지우고 닫기"});
  discard.append(keep,clear);
  const close = el("button", {type:"button",className:"btn",text:"닫기"});
  const dialog = el("dialog", {className:"feedback-dialog", "aria-labelledby":"feedback-dialog-title"},
    el("div", {className:"feedback-dialog-header"}, el("h2",{id:"feedback-dialog-title",text:"버그·제안 보내기"}),close),discard);
  const build = () => submissionForm(createTurnstileControl, {}, message => {
    dirty = false;
    dialog.close();
    status.replaceChildren(message + " ",el("a",{href:"#feedback-inbox",text:"내 제보에서 답 보기"}));
    showToast(message);
    void inbox.refresh();
  });
  let dirty = false, form = build();
  dialog.append(...feedbackHints(),form);
  const errors = new MutationObserver(() => {
    const message=form.querySelector(".composer-feedback");
    if (message?.textContent && dialog.open && (toast.hidden || toast.firstElementChild?.textContent!==message.textContent)) { dialog.append(toast); showToast(message.textContent,true); }
  });
  errors.observe(form.querySelector("[aria-live]"),{subtree:true,childList:true,characterData:true});

  for (const event of ["input","change"]) dialog.addEventListener(event,()=>{dirty=true;});
  function requestClose() {
    if (form.querySelector("textarea").disabled) return;
    if (dirty) { discard.hidden=false; keep.focus(); }
    else dialog.close();
  }
  close.onclick=requestClose;
  dialog.addEventListener("keydown",event=>{
    if (event.key==="Escape" && !event.isComposing) {event.preventDefault();event.stopPropagation();requestClose();}
  });
  dialog.addEventListener("cancel",event=>{event.preventDefault();requestClose();});
  dialog.addEventListener("close",()=>{discard.hidden=true;status.after(toast);open.focus();});
  keep.onclick=()=>{discard.hidden=true;close.focus();};
  clear.onclick=()=>{
    form.querySelector("#feedback-image")?.closest(".field")?.querySelector("button")?.click();
    const next=build();errors.disconnect();form.replaceWith(next);form=next;errors.observe(form.querySelector("[aria-live]"),{subtree:true,childList:true,characterData:true});dirty=false;dialog.close();
  };
  open.onclick=()=>{dialog.showModal();form.querySelector("select").focus();};
  queueMicrotask(()=>{if (dialog.isConnected) open.click();});
  return el("div",{className:"doc-list"},open,status,toast,inbox.section,dialog,
    ...(promptsReturn ? [el("a",{className:"btn",href:promptsReturn,rel:"noopener",text:"프롬프트 자료실로 돌아가기"})] : []));
}

export function renderFeedback(root, { createTurnstileControl }) {
  root.replaceChildren(el("div", { className: "public-page feedback-page" },
    el("header", { className: "public-header" },
      el("a", { className: "brand-lockup", href: "/", text: BRAND_NAME }),
      buildHeaderThemeSwitch("화면 테마")),
    el("main", { id: "main-focus", tabindex: "-1", className: "flow-card doc-list" },
      el("h1", { text: "버그·제안 보내기" }),
      standaloneFeedback(createTurnstileControl))));
}
