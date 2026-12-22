import { el, icon } from "./dom.js?v=2.3.0&community=1";

export const communityDestinations = [
  ["카톡 공지방", "https://open.kakao.com/o/gm9tRoJh", "mail"],
  ["카톡 대화방", "https://open.kakao.com/o/p5VXOZFi", "users"],
  ["1:1 문의", "https://open.kakao.com/o/s88zv6pf", "person"],
  ["Threads", "https://www.threads.com/@arsene.94", "conversation"],
  ["Instagram", "https://www.instagram.com/arsene.ai/", "camera"],
  ["YouTube", "https://www.youtube.com/@Arsene-ai", "video"],
  ["홈페이지", "https://arsen-ai.com/", "home"],
];
const title = "소식·함께하기";

export function communityLinks() {
  return el("nav", { className: "mailbox-community", "aria-label": title },
    el("p", { text: title }),
    el("div", { className: "mailbox-community-links" }, communityDestinations.map(([label, address, symbol]) => {
      const url = new URL(address);
      url.searchParams.set("from", "mailbox");
      return el("a", { className: "btn", href: url.href, target: "_blank",
        rel: "noopener noreferrer", referrerpolicy: "no-referrer" },
        icon(symbol, "icon-sm"), label, el("span", { className: "sr-only", text: " (새 창)" }));
    })),
  );
}
