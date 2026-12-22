import { el } from "./dom.js?v=2.3.0";
let dispose;
let turnstileLoading;
export function disposeTurnstile() {
  dispose?.();
  dispose = undefined;
}

export function createTurnstileControl(onTokenChange) {
  const sitekey =
    document.querySelector('meta[name="turnstile-sitekey"]')?.getAttribute("content")?.trim() || "";
  const human = document.querySelector('meta[name="human-origin"]');
  const origin = human?.content;
  if(origin){
    const frame=el("iframe",{title:"사람 확인"});
    frame.setAttribute("sandbox","allow-scripts allow-same-origin");
    frame.referrerPolicy="no-referrer";
    frame.width="280";frame.height="75";
    const nonce=crypto.randomUUID();
    const accept=event=>{
      if(event.origin!==origin || event.source!==frame.contentWindow || event.data?.type!=="human-result" ||
         event.data.nonce!==nonce || typeof event.data.token!=="string" || event.data.token.length>2048)return;
      onTokenChange(event.data.token);
    };
    const reset=()=>{onTokenChange("");frame.src=origin+"/human";};
    frame.onload=()=>frame.contentWindow?.postMessage({type:"human-start",nonce},origin);
    window.addEventListener("message",accept);
    dispose=()=>{window.removeEventListener("message",accept);frame.remove();};
    reset();
    return {element:frame,reset};
  }
  const isLocal = ["127.0.0.1", "localhost", "mailbox.localhost", "[::1]"].includes(window.location.hostname);
  if (isLocal && sitekey === "1x00000000000000000000AA") {
    const check = el("input", { type: "checkbox" });
    const reset = () => {
      check.checked = false;
      onTokenChange("");
    };
    check.addEventListener("change", () => {
      onTokenChange(check.checked ? "XXXX.DUMMY.TOKEN.XXXX" : "");
    });
    return {
      element: el("label", { className: "check-row" }, check, "사람 확인 (로컬 테스트)"),
      reset,
    };
  }

  const slot = el("div", { className: "field" });
  let widget;
  const unavailable = () => {
    onTokenChange("");
    slot.textContent = "사람 확인을 불러올 수 없습니다. 잠시 뒤 다시 열어 주세요.";
  };
  if (!sitekey || human?.dataset.direct !== "true") {
    unavailable();
  } else {
    turnstileLoading ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.onload = () => typeof window.turnstile?.render === "function" ? resolve() : script.onerror();
      script.onerror = () => {
        script.remove();
        turnstileLoading = undefined;
        reject();
      };
      document.head.append(script);
    });
    turnstileLoading.then(() => {
      if (!slot.isConnected) return;
      widget = window.turnstile.render(slot, {
        sitekey,
        size: "flexible",
        callback: onTokenChange,
        "expired-callback": () => onTokenChange(""),
        "error-callback": () => onTokenChange(""),
      });
    }).catch(unavailable);
  }
  dispose = () => {
    if (widget !== undefined) window.turnstile.remove(widget);
  };
  return {
    element: slot,
    reset: () => {
      onTokenChange("");
      if (widget !== undefined) window.turnstile.reset(widget);
    },
  };
}
