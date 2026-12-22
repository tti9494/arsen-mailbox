import { BRAND_NAME } from "./constants.js?v=2.3.0";
import { el } from "./dom.js?v=2.3.0";
import { applyTheme, getThemeMode, initTheme, onThemeChange } from "./theme.js?v=2.3.0";
import { createTurnstileControl, disposeTurnstile } from "./human.js?v=2";
initTheme();
// 733: the same theme icon menu as the mailbox first screen (app-room-519.js buildThemeMenu).
function themeMenu() {
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("class", "icon"); svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of [["circle", { cx: 12, cy: 12, r: 8 }], ["path", { d: "M12 4a8 8 0 0 1 0 16z", fill: "currentColor" }]]) {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    svg.append(n);
  }
  const trigger = el("button", { type: "button", className: "btn btn-icon public-header-icon", id: "theme-menu-button",
    "aria-haspopup": "menu", "aria-expanded": "false", "aria-controls": "theme-menu-list", "aria-label": "테마 모드", title: "테마 모드" }, svg);
  const items = [["system", "시스템"], ["light", "밝게"], ["paper", "종이"], ["dark", "어둡게"]].map(([mode, label]) =>
    el("button", { type: "button", role: "menuitemradio", className: "theme-menu-item", tabindex: "-1", dataset: { themeOpt: mode },
      onClick: () => { applyTheme(mode, true); close(true); } }, label));
  const list = el("div", { className: "theme-menu-list", id: "theme-menu-list", role: "menu", "aria-labelledby": "theme-menu-button", hidden: true }, ...items);
  const wrap = el("div", { className: "theme-menu" }, trigger, list);
  const sync = () => items.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.themeOpt === getThemeMode())));
  const outside = (e) => { if (!wrap.contains(e.target)) close(false); };
  function open() {
    sync(); list.hidden = false; trigger.setAttribute("aria-expanded", "true");
    (items.find((b) => b.getAttribute("aria-checked") === "true") || items[0]).focus();
    document.addEventListener("pointerdown", outside, true);
  }
  function close(returnFocus) {
    if (list.hidden) return;
    list.hidden = true; trigger.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    if (returnFocus) trigger.focus();
  }
  trigger.addEventListener("click", () => (list.hidden ? open() : close(true)));
  list.addEventListener("keydown", (e) => {
    const i = items.indexOf(document.activeElement), move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move) { e.preventDefault(); items[(i + move + items.length) % items.length].focus(); }
    else if (e.key === "Escape") { e.preventDefault(); close(true); }
  });
  onThemeChange(sync);
  sync();
  return wrap;
}
document.querySelector("#theme").append(themeMenu());
const $ = (s) => document.querySelector(s),
  forms = $("#forms"),
  status = $("#status");
let confirmToken;
let testEntry = location.hash === "#trial";
// Where to go after a login that started on another ARSEN site. Only these fixed keys are accepted
// (no URL is ever read from the query), so this can never become an open redirect.
const RETURN_KEY = "arsen.account.return";
const returnTargets = { home: "https://arsen-ai.com/" };
const storage = {
  get() { try { return sessionStorage.getItem(RETURN_KEY) || ""; } catch { return ""; } },
  set(v) { try { v ? sessionStorage.setItem(RETURN_KEY, v) : sessionStorage.removeItem(RETURN_KEY); } catch { /* ignore */ } },
};
(function captureReturn() {
  const params = new URLSearchParams(location.search);
  if (!params.has("from")) return;
  const from = params.get("from");
  storage.set(Object.hasOwn(returnTargets, from) ? from : "");
  history.replaceState(null, "", "/account" + location.hash);
})();
// 733: the mailbox first screen's "카카오 로그인/Google 계정으로 로그인" links carry "#with=<provider>". A 303 without
// a fragment keeps it, so it arrives here and that one choice continues to the provider without asking
// again. Only the two fixed names are read; nothing from it is used as a URL, and it is removed at once.
let chosenProvider = (() => {
  const v = new URLSearchParams(location.hash.slice(1)).get("with");
  return v === "kakao" || v === "google" ? v : "";
})();
if (/^#with=/.test(location.hash)) history.replaceState(null, "", "/account");
function consumeConfirmation() {
  confirmToken = new URLSearchParams(location.hash.slice(1)).get("confirm");
  if (location.hash) history.replaceState(null, "", "/account");
}
consumeConfirmation();
let me,
  turnstile = "",
  busy = false,
  control;
const section = (title, ...content) => el("section", null, el("h2", { text: title }), ...content);
const button = (label, act) =>
  el("button", { type: "button", className: "btn", text: label, onClick: () => run(act) });
const field = (text, input) => el("label", { className: "field" }, text, input);
const input = (type, autocomplete) => el("input", { type, autocomplete });
const providerName = { google: "구글", kakao: "카카오", email: "이메일" };
const availableServices = [
  {
    name: "ARSEN AI 홈페이지",
    desc: "arsen-ai.com",
    href: "https://arsen-ai.com/",
    referrerpolicy: "no-referrer",
  },
  { name: BRAND_NAME, desc: "우편함 바로 열기", href: "/go/mailbox" },
  { name: "내 방 목록", desc: "참여 중인 방 바로가기", href: "/go/mailbox?destination=rooms" },
  { name: "스토어 · 구매 보관함", desc: "무료 테마·구매 복원", href: "/store" },
];
// 730: 로그인할 때 동의한 카카오·구글 닉네임과 프로필 사진(본인 화면에만 표시).
function profileCard(p) {
  return el(
    "div",
    { className: "account-profile" },
    p.picture
      ? el("img", { src: p.picture, alt: "", width: 40, height: 40, referrerpolicy: "no-referrer", loading: "lazy" })
      : null,
    el("strong", { text: p.nickname || "프로필" }),
  );
}
function servicesSection() {
  return section(
    "사용할 수 있는 서비스",
    el(
      "ul",
      { className: "account-services" },
      ...availableServices.map((svc) =>
        el(
          "li",
          null,
          el(
            "a",
            {
              className: "account-service-link",
              href: svc.href,
              ...(svc.referrerpolicy ? { referrerpolicy: svc.referrerpolicy } : {}),
            },
            el("span", { className: "account-service-title", text: svc.name }),
            el("span", { className: "account-service-desc", text: svc.desc }),
          ),
        ),
      ),
    ),
  );
}
async function api(path, body, key) {
  const res = await fetch("/api/account/" + path, {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(key ? { Authorization: "Bearer " + key } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok)
    throw Error(
      res.status === 429
        ? "시도가 많습니다. 잠시 뒤 다시 시도해 주세요."
        : res.status === 409
          ? "이미 다른 계정에 연결된 공간입니다."
          : "인증 정보와 사람 확인을 확인해 주세요. 링크가 만료됐다면 새로 요청해 주세요.",
    );
  return data;
}
async function logout(path) {
  const result = await api(path, {});
  if (!result.device_exit) { (await import("./device-storage.js")).forgetDevice(); return; }
  const form = el("form",{method:"post",action:result.device_exit});
  // A cross-origin POST needs our origin. Only this final navigation discloses it.
  document.querySelector('meta[name="referrer"]').content = "strict-origin";
  forms.replaceChildren(form);
  form.submit();
}
async function run(act) {
  if (busy) return;
  const submittedControl = control;
  busy = true;
  forms.setAttribute("aria-busy", "true");
  status.textContent = "";
  try {
    await act();
  } catch (e) {
    status.textContent = e.message;
  } finally {
    busy = false;
    forms.removeAttribute("aria-busy");
    if (control === submittedControl && control?.element.isConnected) control.reset();
  }
}
async function start(purpose, email, consent) {
  await api("email/start", { purpose, email, turnstile, consent });
  status.textContent =
    "요청을 접수했습니다. 받을 수 있는 주소라면 5분 안에 이메일의 확인 링크를 열어 주세요.";
}
const socialLabel = { kakao: "카카오 로그인", google: "Google 계정으로 로그인" };
const socialIcon = { kakao: "/icons/kakao-symbol.svg", google: "/icons/google-g.png" };
function socialButton(provider) {
  return el(
    "button",
    { type: "button", className: "social-btn social-btn--" + provider, onClick: () => run(() => social(provider, "login")) },
    el("img", { className: "social-btn-icon", src: socialIcon[provider], width: 20, height: 20, alt: "" }),
    el("span", { className: "social-btn-label", text: socialLabel[provider] }),
  );
}
async function social(provider, intent) {
  const result = await api("oauth/" + provider + "/start", { intent, consent: intent === "link" });
  location.assign(result.url);
}
function human() {
  control = createTurnstileControl((t) => {
    turnstile = t;
  });
  return control.element;
}
async function render() {
  me = await api("me");
  const providers = Array.isArray(me.oauth_providers) ? me.oauth_providers.filter(p => p === "google" || p === "kakao") : [];
  disposeTurnstile?.();
  turnstile = "";
  forms.replaceChildren();
  if (testEntry) {
    const proof = input("password", "off");
    forms.append(section("지정 시험자 확인", field("시험용 코드", proof), button("확인", async () => {
      const value = proof.value;
      proof.value = "";
      await api("oauth-trial", { proof: value });
      testEntry = false;
      await render();
    })));
    status.textContent = "";
    return;
  }
  if (confirmToken && me.mail_reauth) {
    const pass = input("password", "new-password");
    forms.append(
      section(
        "이메일 확인",
        el("p", {
          text: "가입·비밀번호 재설정·이메일 로그인 추가는 새 비밀번호가 필요합니다. 공간 복구와 로그인 수단 연결 재인증은 확인 버튼만 눌러 주세요.",
        }),
        field("새 비밀번호 (필요한 경우 12~128자)", pass),
        button("확인하기", async () => {
          await api("email/confirm", { token: confirmToken, password: pass.value });
          pass.value = "";
          confirmToken = null;
          await render();
        }),
      ),
    );
    status.textContent = "";
    return;
  }
  if (me.account_id && me.sso_pending) { storage.set(""); location.replace("/api/sso/resume"); return; }
  const pendingReturn = storage.get();
  if (me.account_id && pendingReturn) {
    storage.set("");
    // Only a login finished in this tab ("!" was set when the login form was shown) leaves for the
    // starting site; arriving already logged in keeps the account page.
    if (pendingReturn.endsWith("!") && !me.sso_pending) {
      const target = returnTargets[pendingReturn.slice(0, -1)];
      if (target) { location.replace(target); return; }
    }
  }
  document.querySelector("#account h1").textContent = me.account_id ? "내 계정" : "로그인";
  document.title = (me.account_id ? "내 계정" : "로그인") + " · ARSEN AI";
  document.body.classList.toggle("account-signed-in", !!me.account_id);
  if (!me.account_id) {
    const email = input("email", "email"),
      pass = input("password", "current-password");
    if (pendingReturn && !me.sso_pending) storage.set(pendingReturn.replace(/!$/, "") + "!");
    const order = ["kakao", "google"].filter((p) => providers.includes(p));
    let notice = "";
    const chosen = chosenProvider;
    chosenProvider = "";
    if (chosen && order.includes(chosen) && !testEntry && !confirmToken) {
      status.textContent = (chosen === "kakao" ? "카카오" : "Google") + " 로그인으로 이동합니다.";
      try { await social(chosen, "login"); return; } catch (e) { notice = e.message; }
    }
    if (order.length) forms.append(el("p", { className: "account-sub", text: "카카오나 Google 계정 하나로 우편함·아카이브·스토어를 함께 씁니다." }));
    if (order.length) forms.append(el("div", { className: "social-login", role: "group", "aria-label": "간편 로그인" }, ...order.map(socialButton)));
    if (me.password_login) forms.append(
      section(
        "이메일로 계속",
        field("이메일", email),
        field("비밀번호", pass),
        human(),
        button("이메일 로그인", async () => {
          await api("email/login", { email: email.value, password: pass.value, turnstile });
          pass.value = "";
          await render();
        }),
        me.email_actions && button("가입 확인 메일 받기", () => start("signup", email.value)),
        me.email_actions && button("비밀번호 재설정", () => start("reset", email.value)),
      ),
    );
    forms.append(el("p", { className: "account-key-only" }, el("a", { href: "/api/account/key-only", text: "공간 열쇠로 우편함 열기" })));
    status.textContent = notice || (providers.length || me.password_login ? "" : "계정 로그인을 준비하고 있습니다.");
    return;
  }
  status.textContent = me.email;
  if (me.profile) forms.append(profileCard(me.profile));
  forms.append(servicesSection());
  forms.append(
    section(
      "로그인 수단",
      el("p", { text: me.methods.map((m) => providerName[m.provider]).join(" · ") }),
      me.mail_reauth && human(),
      ...(me.mail_reauth ? [...(me.email_actions ? ["email"] : []), ...providers] : [])
        .filter((p) => !me.methods.some((m) => m.provider === p))
        .map((p) => {
          if (me.fresh_action !== "link:" + p)
            return button(providerName[p] + " 연결 전 재인증", () => start("link:" + p));
          if (p !== "email")
            return button(providerName[p] + " 수단 연결에 동의하고 계속", () => social(p, "link"));
          const address = input("email", "email");
          return el(
            "div",
            null,
            field("추가할 이메일", address),
            button("이메일 수단 연결에 동의하고 확인 메일 받기", () =>
              start("add-email", address.value, true),
            ),
          );
        }),
      button("이 기기에서 로그아웃하고 열쇠 비우기", () => logout("logout-device")),
      button("모든 기기에서 로그아웃", () => logout("logout")),
    ),
  );
  const key = input("password", "off");
  forms.append(
    section(
      "내 공간",
      ...me.spaces.map((p) =>
        el(
          "div",
          null,
          el("strong", { text: p.nickname || p.id }),
          me.fresh_action === "rotate:" + p.id
            ? button("기존 열쇠 폐기 및 새 열쇠 발급", async () => {
                const result = await api("spaces/rotate", { space_id: p.id });
                forms.replaceChildren(
                  section(
                    "새 공간 열쇠",
                    el("p", { text: "이 열쇠를 안전한 곳에 복사하세요. 모든 계정 세션을 종료했습니다." }),
                    el("p", { text: "활성 참가자·AI 비서 열쇠 " + result.active_participants + "개" }),
                    result.active_participants > 0 && el("p", {
                      text: "탈취가 의심되면 새 공간 열쇠로 우편함에 들어가 참가자·비서 열쇠를 일괄 회수하세요.",
                    }),
                    el("output", { text: result.key }),
                    el("a", { href: "/account", text: "계정으로 돌아가기" }),
                  ),
                );
                status.textContent = "";
              })
            : me.mail_reauth && button("열쇠 재발급을 위한 재인증", () => start("rotate:" + p.id)),
        ),
      ),
      field("기존 공간 열쇠", key),
      button("이 계정에 공간 연결", async () => {
        const proof = key.value.trim();
        key.value = "";
        await api("spaces/link", {}, proof);
        await render();
      }),
      el("p", null, el("a", { href: "/go/mailbox", text: "초대 코드로 새 공간 만들기" })),
    ),
  );
  if (me.notices.length)
    forms.append(
      section(
        "보안 알림",
        ...me.notices.map((n) =>
          el("p", {
            text:
              new Date(n.at * 1000).toLocaleString("ko-KR") +
              " · 공간 " +
              n.space_id +
              "의 공간 열쇠를 교체했습니다.",
          }),
        ),
      ),
    );
}
function refresh() { render().catch((e) => (status.textContent = e.message)); }
window.addEventListener("hashchange", () => { testEntry = location.hash === "#trial"; consumeConfirmation(); refresh(); });
refresh();
