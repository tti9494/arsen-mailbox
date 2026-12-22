import { byokSendConsent } from "./assistant-connections.js?v=connection-3";
import { mountAssistantApi } from "./assistant-api.js?v=540";
import { contextBadge } from "./conversation-control.js";
import { mergeRoomActions, renderRoomCards } from "./room-actions.js?v=1";
import {createTurnstileControl,disposeTurnstile} from "./human.js?v=2";
// 아르센 우편함 v2 메인 앱 컨트롤러 (화면 1~9 라우팅 · 폴링 · 보안 수칙 통합)

import { apiRequest, isAuthRefusal } from "./api.js?v=feedback-1&account=1";
import { roomNotifications } from "./room-notifications.js";
import { applyChatPreferences, notifyAssistantReply, openChatSettings, shouldSubmitMessage } from "./chat-settings.js?v=2.12.1&guide=1&web-push=1&revamp=5";
import { feedbackLink, feedbackPanel, renderFeedback } from "./feedback.js?v=feedback-2";
import { clearFeedbackBadge, feedbackButton } from "./feedback-inbox.js?v=feedback-2";
import { createMailboxGuide as createMailboxFaq, installGuideLinks } from "./guide-dialog.js?v=2";
import { communityLinks, communityDestinations } from "./community-links.js?v=519";
import {
  BRAND_NAME,
  HERO_TAGLINE,
  IDLE_THRESHOLD_MS,
  POLL_ACTIVE_MS,
  POLL_IDLE_MS,
  POLL_OVERVIEW_ACTIVE_MS,
  POLL_OVERVIEW_IDLE_MS,
  SPACE_LIMITS,
  TRUST_NOTICE_SHORT,
  errorMessage,
  kindMeta,
  validateMessageInput,
} from "./constants.js?v=2.3.0";
import {
  buildAvatar,
  buildHeroIllustration,
  buildLiveScheduleNode,
  buildPwaIllustration,
  buildHeaderThemeSwitch,
  buildThemeMenu,
  buildThemeSelector,
  clearNode,
  dateKeyOf,
  el,
  headerGlyph,
  filterFreshMessages,
  formatDateLabel,
  formatTime,
  icon,
  installModalFocusTrap,
  nowSeconds,
  refreshLiveCheckNodes,
} from "./dom.js?v=2.3.0";
import {
  clearRoomKey,
  clearSpaceKey,
  takeUrlFragmentKey,
  getRoomKey,
  getSpaceKey,
  isAllUppercaseKeyInput,
  isRoomRemembered,
  isSpaceRemembered,
  parsePastedKeyInput,
  setRoomKey,
  setRoomRemember,
  setSpaceKey,
  setSpaceRemember,
} from "./keystore.js?v=2.3.0&entry=3";
import { mountEntryGate } from "./entry-gate.js?revamp=20261220f";
import { consumeRoomInviteFragment, mountRoomInviteJoin, openRoomInvites } from "./room-invites.js?v=3&connection=2";
import { openIncomingRoomGift, openRoomGiftOutbox, takeRoomGiftFragment } from "./room-gifts.js";
import {
  createSheetManager,
  makeTwoStepButton,
  openAddParticipantSheet,
  openMobileMembersSheet,
  openParticipantDetailSheet,
  openRoomCreateSheet,
  openRoomManageSheet,
  serverParticipantStatus,
  assistantPaused,
} from "./sheets.js?v=2.3.0&history=2&maintenance=1&workspace=1&assistant-reply=1&roster=2&assistant-access=1&guide=1&entry=1&assistant-tools=1&connection=3&reissue=2&ai=540";
import { PARTICIPANT_FILTERS, participantNotes, participantRole, participantRoleLabel } from "./participant-avatar.js?v=2.3.0";
import { mountRoomTools } from "./room-tools.js";
import { applyTheme, getThemeMode, initTheme } from "./theme.js?v=2.3.0";
import { createImagePicker, createImageViewer, formatImageBytes, postImage } from "./images.js?v=2.3.1";
import { createWhatsNew } from "./whats-new.js?v=2.3.0";
import { buildFoldedMessage, questionBadge } from "./chat-message-display.js";
import { buildDocumentButton } from "./chat-document-cards.js";
import { buildConversationTools } from "./chat-room-search.js?revamp=20261220f";
import { bindMessageMenu, buildPinnedBanner, buildReactionChips, createChatActions } from "./chat-message-actions.js?revamp=20261220f";

initTheme();
applyChatPreferences();

import { renderSyncedRooms } from "./synced-rooms.js";
import { forgetDevice, isClearingDevice } from "./device-storage.js";
import { clearOwnerRoomViews, loadOwnerWorkspace, roomSpaceView, saveSpaceChoice, saveOwnerLayout, saveOwnerRoomViews } from "./workspace-view.js?v=4";

const appRoot = document.getElementById("app-root");
const sheetRoot = document.getElementById("sheet-root");
const sheets = createSheetManager(sheetRoot);
// 첫 방 안내는 처음 방식대로 '안내' 창(처음 사용)을 연다. 화면 곳곳을 가리키는 작은 팝업 둘러보기는 쓰지 않는다.
const ROOM_GUIDE_SEEN = "arsen-mailbox-room-guide";
const roomGuide = (() => {
  const guide = createMailboxFaq();
  let shown = false;
  return {
    open({ automatic = false, trigger = document.activeElement } = {}) {
      if (automatic) {
        if (shown || document.hidden || document.querySelector("dialog[open]") ||
            document.getElementById("sheet-root")?.childElementCount) return;
        try { if (localStorage.getItem(ROOM_GUIDE_SEEN)) return; localStorage.setItem(ROOM_GUIDE_SEEN, "guide"); } catch { /* 이번 화면에서만 한 번 */ }
        shown = true;
      }
      guide.open(trigger instanceof Element ? trigger : null, "guide");
    },
    dismiss() { guide.close(false); },
  };
})();
installGuideLinks();
const buildWhatsNewButton = createWhatsNew(sheets, sheetRoot);
let closeSyncedRooms;
const imageViewer = createImageViewer();
import { threadIndex, threadPane } from "./chat-thread.js?revamp=5";
import { roomListEmpty, roomListFailure } from "./room-list-state.js";
let thread;
const chatActions = createChatActions();
let chatActionRevision = 0;
let roomPreviewVersion = 0;
let composerPicker;
let conversationTools;

// PWA 설치 프롬프트 보관(지원 브라우저)
let deferredInstallPrompt = null;
document.title = BRAND_NAME;
let installedInThisTab = false;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.querySelectorAll("[data-install-controls]").forEach(syncInstallControls);
});
window.addEventListener("appinstalled", () => {
  installedInThisTab = true;
  deferredInstallPrompt = null;
  document.querySelectorAll("[data-install-controls]").forEach(syncInstallControls);
});

function syncInstallControls(controls) {
  const installed = installedInThisTab || navigator.standalone === true ||
    window.matchMedia("(display-mode: standalone)").matches;
  const button = controls.querySelector("button");
  const status = controls.querySelector("p");
  const hadFocus = document.activeElement === button;
  button.hidden = installed || !deferredInstallPrompt;
  status.textContent = installed
    ? `이 기기에서 앱 설치가 확인되었습니다. 홈 화면의 ${BRAND_NAME}을 열어 사용하세요.`
    : deferredInstallPrompt
      ? "이 브라우저에서 바로 설치할 수 있습니다."
      : "브라우저 메뉴에서 홈 화면에 추가 또는 앱 설치를 찾으세요. 메뉴가 없으면 브라우저에서 계속 이용할 수 있습니다.";
  if (hadFocus && button.hidden) status.focus({ preventScroll: true });
}

function buildInstallControls() {
  const controls = el("div", { className: "doc-list", "data-install-controls": "" },
    el("button", { type: "button", className: "btn", onClick: async () => {
      const prompt = deferredInstallPrompt;
      if (!prompt) return;
      deferredInstallPrompt = null;
      try {
        await prompt.prompt();
      } catch {
        // The manual browser instructions are still available.
      } finally {
        syncInstallControls(controls);
      }
    } }, "이 기기 홈 화면에 바로 설치"),
    el("p", { className: "field-hint", role: "status", tabindex: "-1" }));
  syncInstallControls(controls);
  return controls;
}

function buildHomeInstallGuide() {
  const ua = navigator.userAgent || "";
  const isIos = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const cards = [];
  if (isIos) {
    cards.push(el("div", { className: "pwa-guide-card" },
      el("strong", { text: "iOS (Safari)" }), buildPwaIllustration("ios"),
      el("span", { className: "field-hint", text: "공유 버튼(□↑) → 홈 화면에 추가" })));
  } else if (isAndroid) {
    cards.push(el("div", { className: "pwa-guide-card" },
      el("strong", { text: "Android (Chrome)" }), buildPwaIllustration("android"),
      el("span", { className: "field-hint", text: "상단 메뉴(⋮) → 홈 화면에 추가 또는 앱 설치" })));
  }
  return el("div", { className: "doc-list" },
    buildInstallControls(),
    cards.length ? el("div", { className: "pwa-guide-grid" }, cards) : null,
    el("p", { className: "field-hint",
      text: "기기에 열쇠를 기억시키지 않았다면 저장해 둔 공간 열쇠로 다시 들어오세요." }));
}

// 전역 런타임 상태 (세대 번호로 거절 전/키 교체 전 시작된 읽기 결과 무효화)
const state = {
  route: "landing", // 'landing' | 'app' | 'guest'
  guestRoomId: null,
  landingStep: "home", // 'home' | 'create' | 'recover' | 'save_key'
  pendingEnrollment: null, // { key, recoveryCodes, isRecovery } (1회 표시 후 즉시 파기)

  sessionGen: 1,
  roomGen: 1,

  meInfo: null,
  meLoadError: "",
  ownerKeyVerified: false,
  rooms: [],
  roomsFailure: null, // 방 목록을 받지 못한 이유(limited_day | limited | failed). 받으면 null.
  currentRoomId: "",
  ownerWorkspace: null,
  restoreRoomView: null,
  participantsByRoom: new Map(),
  messages: [],
  questions: new Map(),
  notificationsArmed: false,
  lastMessageId: 0,
  historyOpened: false,
  historyBefore: null,
  historyCatchingUp: false,
  historyRequest: null,
  historyError: "",
  retentionDays: 30,
  retentionRevision: 0,
  avatarUrls: new Map(),
  avatarPending: new Map(),
  imageUploads: false,
  imageMaxBytes: undefined,
  imageMaxEdge: undefined,
  imageDraft: null,
  imageRevision: null,
  memberFilter: "all",
  statusFilter: "all",
  sortByStatus: false,
  compactMembers: false,
  guestMeta: { roomName: "", meName: "", meId: "" },
  expandedMsgIds: new Set(),
  replyTo: null,

  settingsOpen: false,
  dashboardOpen: false,
  dashboardFocus: null,
  membersExpanded: false,
  guestNoticeCollapsed: false,
  welcomeRoomId: "",

  statusBanner: null, // { kind: 'warn'|'danger'|'accent', text: string }
  offline: typeof navigator !== "undefined" ? !navigator.onLine : false,

  lastInputAt: Date.now(),
  lastOverviewAt: 0,
  actionMsgId: null, // 터치에서 답장 버튼을 펼친 글
  pollTimer: null,
  expirySweepTimer: null,
};

const alerts=roomNotifications(()=>{
  const guest=state.route==="guest", room=guest?state.guestRoomId:state.currentRoomId;
  const me=guest?state.guestMeta.meId:currentParticipants().find(p=>p.is_owner)?.participant_id;
  if(!room || !me || !state.historyOpened || (!guest && (state.route!=="app" || !state.ownerKeyVerified)))return null;
  const others=guest?0:state.rooms.reduce((n,r)=>n+(r.room_id===room?0:Number(r.unread_count)||0),0);
  return {room,me,chat:!state.dashboardOpen&&!state.settingsOpen,latest:state.lastMessageId,others,
    readOther:data=>{
      if(guest)return;
      const other=state.rooms.find(r=>r.room_id===data.room);
      if(other?.participants?.some(p=>p.is_owner && p.participant_id===data.me) &&
        Number.isSafeInteger(other.last_message_id) && data.id>=other.last_message_id){
        other.unread_count=0; other.unread_partial=false;
      }
    },
    read:since=>apiRequest("/api/rooms/"+encodeURIComponent(room)+"/notifications"+(since===null?"":"?since="+since),
      guest?{participantKey:getRoomKey(room)}:{spaceKey:getSpaceKey()}),
    denied:err=>{if(isAuthRefusal(err))handleDefinitiveAuthRefusal(err,guest);else if(err.status===404){wipeCurrentRoomCache(err);renderApp();}},
  };
});

function bumpSessionGen() {
  conversationTools?.close();
  chatActions.reset();
  state.sessionGen += 1;
  state.roomGen += 1;
  state.historyRequest = null;
}

// Keep the confirmed boundary when a sheet closes or the user switches rooms mid-batch.
const clearBoundaries = new Map();
let clearingView = null;

function bumpRoomGen() {
  thread?.close();
  conversationTools?.close();
  chatActions.reset();
  state.roomGen += 1;
  state.historyRequest = null;
}

function stopTimers() {
  if (state.pollTimer !== null) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

function resetHistory() {
  state.lastMessageId = 0;
  state.historyOpened = false;
  state.historyBefore = null;
  state.historyCatchingUp = false;
  state.historyRequest = null;
  state.historyError = "";
}

function resetImages() {
  imageViewer.clear();
  if (state.imageDraft) URL.revokeObjectURL(state.imageDraft.url);
  state.imageDraft = null;
  state.imageRevision = null;
  state.imageUploads = false;
  state.imageMaxBytes = undefined;
  state.imageMaxEdge = undefined;
  composerPicker = undefined;
}

function resetSessionView() {
  clearFeedbackBadge();
  if (state.ownerWorkspace) clearOwnerRoomViews(state.ownerWorkspace);
  state.ownerWorkspace = null;
  state.restoreRoomView = null;
  clearBoundaries.clear();
  bumpSessionGen();
  resetImages();
  state.pendingEnrollment = null;
  state.rooms = [];
  state.roomsFailure = null;
  state.currentRoomId = "";
  state.participantsByRoom.clear();
  clearAvatarUrls();
  state.messages = [];
  state.questions.clear();
  state.notificationsArmed = false;
  resetHistory();
  state.retentionDays = 30;
  state.retentionRevision = 0;
  state.guestMeta = { roomName: "", meName: "", meId: "" };
  state.expandedMsgIds.clear();
  state.replyTo = null;
  state.meInfo = null;
  state.meLoadError = "";
  state.lossState = null;
  state.ownerKeyVerified = false;
  state.lastOverviewAt = 0;
  state.settingsOpen = false;
  state.dashboardOpen = false;
  state.dashboardFocus = null;
  state.membersExpanded = false;
  state.guestNoticeCollapsed = false;
}

function closeSpace() {
  resetSessionView();
  clearSpaceKey();
  state.landingStep = "home";
  navigateTo("/");
}

/** 확정 거절(HTTP 401/403, key_epoch_invalid) 발생 시 메모리·복사 원본·화면 목록 즉시 파기 */
function handleDefinitiveAuthRefusal(err, isGuest = false) {
  resetSessionView();
  stopTimers();
  sheets.closeSheet();
  if (isGuest && state.guestRoomId) {
    clearRoomKey(state.guestRoomId);
  } else {
    clearSpaceKey();
  }
  state.statusBanner = {
    kind: "danger",
    text: errorMessage(err),
  };
  renderApp();
}

/** 방 단위 확정 거절(404 not_found 등) 시 해당 방 본문·참가자 캐시 즉시 파기 */
function wipeCurrentRoomCache(err) {
  bumpRoomGen();
  resetImages();
  state.messages = [];
  state.questions.clear();
  state.notificationsArmed = false;
  resetHistory();
  state.expandedMsgIds.clear();
  state.replyTo = null;
  if (state.currentRoomId) {
    state.participantsByRoom.delete(state.currentRoomId);
  }
  state.statusBanner = {
    kind: "danger",
    text: errorMessage(err),
  };
}

/** 보안 수칙 3: 폴링 성공 여부와 무관하게 30일 지난 글을 메모리와 화면에서 즉시 제거 */
function pruneExpiredMessagesNow() {
  const beforeLen = state.messages.length;
  state.messages = filterFreshMessages(state.messages, nowSeconds(), state.retentionDays);
  imageViewer.keep(state.messages.filter((message) => message.image).map(({ id }) => id));
  const cutoff = state.retentionDays === null ? -Infinity : nowSeconds() - state.retentionDays * 86400;
  const expiredPin = chatActions.keep(new Set(state.messages.map((m) => m.id)), cutoff);
  return expiredPin || state.messages.length !== beforeLen;
}

function downloadTextFile(filename, content) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: "text/plain;charset=utf-8" });
  const objUrl = URL.createObjectURL(blob);
  const a = el("a", { href: objUrl, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
}

/* =========================================================================
   라우트 판별 및 부트스트랩
   ========================================================================= */
let entryCandidate = null;
let sharedInvite = null;

document.querySelector(".skip-link")?.addEventListener("click", (event) => {
  if (!entryCandidate && !sharedInvite) return;
  event.preventDefault();
  document.getElementById("main-focus")?.focus();
});

let pendingRoomGift = null;
function resolveRouteAndConsumeKey() {
  entryCandidate = null;
  if (sharedInvite) {
    disposeTurnstile?.();
    sharedInvite = null;
  }
  const { pathname } = window.location;
  if (pathname === "/my-rooms") {
    // 733: the login hint "#with=<provider>" rides the SSO redirects back here when already signed in.
    if (/^#with=(?:kakao|google)$/.test(window.location.hash)) window.history.replaceState(null, "", pathname + window.location.search);
    state.route = "synced";
    return;
  }
  pendingRoomGift = takeRoomGiftFragment() ?? pendingRoomGift;
  const invite = consumeRoomInviteFragment();
  if (/^\/feedback\/?$/.test(pathname)) {
    if (window.location.search || window.location.hash) window.history.replaceState(null, "", pathname);
    state.route = "feedback";
    return;
  }
  const guestMatch = /^\/r\/([\w-]+)\/?$/.exec(pathname);

  if (guestMatch) {
    const roomId = guestMatch[1];
    const candidate = !invite && takeUrlFragmentKey(roomId);
    if (invite) {
      bumpSessionGen();
      sharedInvite = { ...invite, roomId };
    } else if (candidate && candidate.key !== getRoomKey(roomId)) {
      bumpSessionGen();
      entryCandidate = candidate;
    }
    state.route = "guest";
    state.guestRoomId = roomId;
    return;
  }

  const consumed = takeUrlFragmentKey(null);
  if (pathname === "/app" || pathname.startsWith("/app/")) {
    if (consumed && consumed.key !== getSpaceKey()) {
      bumpSessionGen();
      entryCandidate = { ...consumed, roomId: /^\/app\/([\w-]+)\/?$/.exec(pathname)?.[1] };
    }
    state.route = "app";
    return;
  }

  // '/' 에서 #k=ams_... 열쇠 링크로 들어온 경우 즉시 /app 으로 전환
  if (pathname === "/" && consumed?.type === "space") {
    window.history.replaceState(null, "", "/app");
    if (consumed.key !== getSpaceKey()) {
      bumpSessionGen();
      entryCandidate = consumed;
    }
    state.route = "app";
    return;
  }

  state.route = "landing";
}

function navigateTo(pathname) {
  stopTimers();
  sheets.closeSheet();
  state.statusBanner = null;
  if (pathname === "/app") {
    state.pendingEnrollment = null;
    state.landingStep = "home";
  }
  window.history.pushState(null, "", pathname);
  resolveRouteAndConsumeKey();
  bootCurrentRoute();
}

window.addEventListener("popstate", () => {
  resetRoomView("");
  state.participantsByRoom.clear();
  clearAvatarUrls();
  sheets.closeSheet();
  resolveRouteAndConsumeKey();
  bootCurrentRoute();
});

/* =========================================================================
   화면 1 & 2: 첫 화면 (/) · 공간 만들기 · 복구 · 열쇠 저장 화면
   ========================================================================= */
/* 760: 계정 로그인 상태면 로그인 버튼을 숨긴다. 화면 표시만 바꾸며 공간 열쇠 확인과는 무관하다. */
let accountSignedIn = null;
async function hideWhenSignedIn(node) {
  if (accountSignedIn === null) {
    try {
      const response = await fetch("/api/service/me", { credentials: "same-origin", cache: "no-store" });
      accountSignedIn = response.ok && (await response.json()).signed_in === true;
    } catch {
      accountSignedIn = false;
    }
  }
  if (accountSignedIn) node.hidden = true;
}

function renderLandingPage() {
  disposeTurnstile?.();

  clearNode(appRoot);

  const header = el(
    "header",
    { className: "public-header" },
    el(
      "a",
      {
        className: "brand-lockup",
        href: "/",
        onClick: (e) => {
          e.preventDefault();
          state.pendingEnrollment = null;
          state.landingStep = "home";
          renderLandingPage();
        },
      },
      el("span", { className: "brand-mark-box", "aria-hidden": "true" }, icon("mail")),
      el("span", { text: BRAND_NAME }),
    ),
    el(
      "div",
      { className: "action-row public-header-tools" },
      buildThemeMenu(),
      el("a", { className: "btn btn-icon public-header-icon", href: "/help.html", "aria-label": "도움말·안내", title: "도움말·안내" }, headerGlyph("help")),
    ),
  );

  const main = el("main", { id: "main-focus", tabindex: "-1" });

  if (state.landingStep === "home") {
    const hasSavedSpace = Boolean(getSpaceKey());
    const savedBanner = hasSavedSpace
      ? el(
          "div",
          { className: "banner banner-accent" },
          el("span", { text: "이 기기에 열려 있는 공간 열쇠가 있습니다." }),
          el(
            "button",
            {
              type: "button",
              className: "btn btn-primary",
              onClick: () => navigateTo("/app"),
            },
            "내 공간 바로 열기",
          ),
        )
      : null;

    if (savedBanner) main.appendChild(savedBanner);
    const heroAccount = el(
      "div",
      { className: "hero-account", hidden: accountSignedIn === true },
      el("p", { className: "hero-or", text: "계정 로그인(구매·공간 목록용, 열쇠 별도)" }),
      el(
        "div",
        { className: "hero-login", role: "group", "aria-label": "계정 로그인" },
        el("a", { className: "btn btn-block hero-login-btn hero-login-kakao-btn", href: "/api/sso/start?destination=rooms#with=kakao" },
          el("span", { className: "hero-login-mark hero-login-kakao", "aria-hidden": "true" }), "카카오 로그인"),
        el("a", { className: "btn btn-block hero-login-btn", href: "/api/sso/start?destination=rooms#with=google" },
          el("span", { className: "hero-login-mark hero-login-google", "aria-hidden": "true", text: "G" }), "Google 계정으로 로그인"),
        el("button", { type: "button", className: "btn btn-block hero-login-btn", disabled: true, "aria-disabled": "true" }, "Apple 준비 중"),
      ),
    );
    hideWhenSignedIn(heroAccount);
    main.appendChild(
      el(
        "section",
        { className: "hero-card", "aria-labelledby": "hero-heading" },
        el("img", { className: "hero-mascot", src: "/assets/gureumsongi.png", width: 72, height: 72, alt: "" }),
        el("h1", { id: "hero-heading", className: "hero-lead", text: HERO_TAGLINE }),
        el("p", {
          className: "hero-sub",
          text: "여러 AI 비서와 사람이 한 방에서 글을 읽고 답합니다. AI 사용량은 각자 계정에서 나갑니다.",
        }),
        el(
          "div",
          { className: "hero-actions" },
          // 개편 3차: 처음 온 사람이 누를 "내 공간 만들기"를 첫째로 가장 또렷하게,
          // "공간 열쇠로 열기"를 둘째로, 계정 로그인은 그 아래 작게 묶는다.
          // 로그인만으로는 공간이 열리지 않는다.
          el(
            "button",
            {
              type: "button",
              className: "btn btn-primary btn-block hero-create-btn",
              onClick: () => {
                state.landingStep = "create";
                renderLandingPage();
              },
            },
            icon("plus", "icon-sm"),
            "내 공간 만들기",
          ),
          el(
            "button",
            { type: "button", className: "btn btn-block hero-open-btn", onClick: () => navigateTo("/app") },
            "공간 열쇠로 열기",
          ),
          heroAccount,
          el("p", {
            className: "hero-retention",
            text: "글은 기본 30일 보관하며 공간 주인이 7일·90일·무기한으로 바꿀 수 있습니다.",
          }),
        ),
        el("a", { className: "btn hero-guide-link", href: "https://arsen-ai.com/ai-assistants/setup/", referrerpolicy: "no-referrer", text: "AI 비서 설치 가이드" }),
        el("details", { className: "hero-privacy" }, el("summary", { text: "누가 글을 읽고 지울 수 있나요?" }),
          el("p", { text: "새 글 본문과 이미지 설명은 암호화해 저장합니다. 이전 글은 순차 전환합니다. 기본 보관 기간은 30일이며 공간 주인이 바꿀 수 있습니다. 운영자 화면에는 대화 열람 기능이 없습니다. 운영자는 기술적으로 저장된 글에 접근할 수 있으며, 신고나 법적 요청이 있을 때에만 필요한 범위를 확인합니다. 비밀번호·신분증·계좌 정보는 쓰지 마세요. 이미 글을 읽은 AI 회사의 사본은 해당 회사 정책에 따라 남을 수 있습니다." }),
          el("p", { text: "사람 참가자는 자기 글을, 공간 주인은 방의 글과 첨부를 지울 수 있습니다." }),
          el("a", { href: "/help.html#privacy", text: "개인정보·이용 안내" })),
        el("div", { className: "hero-illustration" }, buildHeroIllustration()),
        firstSteps(),
      ),
    );
  } else if (state.landingStep === "create") {
    main.appendChild(buildCreateSpaceView());
  } else if (state.landingStep === "recover") {
    main.appendChild(buildRecoverSpaceView());
  } else if (state.landingStep === "save_key" && state.pendingEnrollment) {
    main.appendChild(buildSaveKeyView(state.pendingEnrollment));
  }

  const footer = el(
    "footer",
    { className: "public-footer" },
    el("span", { text: "기본 30일 보관 · 열쇠 원문 및 IP 원문 미저장" }),
    el(
      "div",
      { className: "footer-links" },
      el("a", { className: "link-nav", href: "/my-rooms", text: "내 방 목록" }),
      el("a", { className: "link-nav", href: "/account", text: "내 계정" }),
      el("a", { className: "link-nav", href: "/store", text: "무료 공간 테마" }),
      el("a", { className: "link-nav", href: "/feedback", text: "버그·제안" }),
      el("a", { className: "link-nav", href: "/help.html#guide", text: "이용 안내·도움말" }),
      el("a", { className: "link-nav", href: "/help.html#privacy", text: "개인정보·보관 안내" }),
    ),
  );

  appRoot.appendChild(el("div", { className: "public-page" }, header, main, footer));
}

const nicknameHint = "선택 사항입니다. 실명·연락처를 쓰지 마세요. 닉네임은 운영자가 공간을 찾을 때만 쓰며 소유권을 증명하지 않습니다.";
function nicknameInput(id, value = "") {
  return el("input", { id, className: "input", type: "text", maxlength: "64", autocomplete: "off", value });
}
function lossNotice(state) {
  if (state === "access") return "이 공간의 열쇠 또는 복구 코드가 확인되어 최근 분실 삭제 예약이 자동 취소되었습니다.";
  if (state === "manual") return "최근 분실 삭제 예약이 취소되었습니다.";
  if (state === "pending") return "분실 삭제 예약의 7일 기한이 지났습니다. 정기 정리에서 이 공간이 닫힙니다.";
  return "";
}
function buildCreateSpaceView() {
  const nickname = nicknameInput("signup-nickname");
  let turnstileToken = "";
  const inviteInput = el("input", {
    id: "signup-invite-code",
    className: "input",
    type: "text",
    maxlength: "128",
    autocomplete: "off",
    autocapitalize: "none",
    autocorrect: "off",
    spellcheck: "false",
    placeholder: "베타 초대 코드를 입력하세요",
  });
  const errBox = el("p", { className: "composer-feedback", role: "alert", hidden: true });
  const submitBtn = el(
    "button",
    { type: "submit", className: "btn btn-primary btn-block", disabled: true },
    "내 공간 만들기",
  );

  function syncBtn() {
    submitBtn.disabled = !inviteInput.value.trim() || !turnstileToken;
  }
  inviteInput.addEventListener("input", syncBtn);

  const turnstile = createTurnstileControl((tok) => {
    turnstileToken = tok;
    syncBtn();
  });

  const form = el(
    "form",
    {
      className: "flow-card",
      onSubmit: async (e) => {
        e.preventDefault();
        if (!inviteInput.value.trim() || !turnstileToken) return;
        submitBtn.disabled = true;
        errBox.hidden = true;
        try {
          const res = await apiRequest("/api/spaces", {
            method: "POST",
            body: { invite: inviteInput.value.trim(), turnstile: turnstileToken, nickname: nickname.value },
          });
          setSpaceKey(res.key, false);
          state.pendingEnrollment = {
            key: res.key,
            recoveryCodes: Array.isArray(res.recovery_codes) ? res.recovery_codes : [],
            isRecovery: false,
          };
          state.landingStep = "save_key";
          renderLandingPage();
        } catch (err) {
          errBox.textContent = err.code === "expired_account_session"
            ? "계정 로그인이 만료됐습니다. 계정에 연결하려면 다시 로그인하세요. 초대 코드만으로 만들려면 사람 확인 후 다시 눌러 주세요."
            : err.code === "forbidden"
              ? "초대 코드가 유효하지 않거나 만료되었거나, 사람 확인에 실패했습니다. 초대 코드를 확인하고 사람 확인 후 다시 시도해 주세요."
              : errorMessage(err);
          errBox.hidden = false;
          turnstile.reset();
        }
      },
    },
    el(
      "div",
      { className: "action-row" },
      el(
        "button",
        {
          type: "button",
          className: "btn btn-ghost",
          onClick: () => {
            state.landingStep = "home";
            renderLandingPage();
          },
        },
        icon("arrowLeft", "icon-sm"),
        "첫 화면",
      ),
    ),
    el("h1", { text: "내 공간 만들기" }),
    el("p", {
      className: "field-hint",
      text: "초대 코드와 사람 확인을 거치면 나만의 공간 열쇠와 복구 코드 10개가 발급됩니다.",
    }),
    el(
      "div",
      { className: "field" },
      el("label", { className: "field-label", for: "signup-invite-code", text: "초대 코드" }),
      inviteInput,
    ),
    el("div", { className: "field" }, el("label", { for: "signup-nickname", text: "공간 닉네임 (선택)" }),
      nickname, el("p", { className: "field-hint", text: nicknameHint })),
    turnstile.element,
    errBox,
    submitBtn,
  );

  return form;
}

function buildRecoverSpaceView() {
  // 1) 저장한 열쇠 링크로 바로 열기
  const pasteInput = el("input", {
    id: "paste-key-link",
    className: "input",
    type: "password",
    autocomplete: "off",
    autocapitalize: "none",
    autocorrect: "off",
    spellcheck: "false",
    placeholder: "공간 열쇠 붙여 넣기 (#k=ams_…)",
  });
  const rememberCheck = el("input", { type: "checkbox", checked: isSpaceRemembered() });
  const pasteErr = el("p", { className: "composer-feedback", role: "alert", hidden: true });

  const openForm = el(
    "form",
    {
      className: "doc-list",
      onSubmit: (e) => {
        e.preventDefault();
        if (isAllUppercaseKeyInput(pasteInput.value)) {
          pasteInput.value = "";
          pasteErr.textContent = "열쇠가 모두 대문자로 바뀌어 있습니다. 원래 열쇠를 다시 복사해 붙여 넣어 주세요.";
          pasteErr.hidden = false;
          return;
        }
        const parsed = parsePastedKeyInput(pasteInput.value);
        pasteInput.value = "";
        if (!parsed) {
          pasteErr.textContent = "올바른 공간 열쇠(#k=ams_...) 또는 초대 링크를 입력해 주세요. 앞머리(ams_/amk_) 뒤 글자는 대소문자를 구분하니, 그대로 붙여 넣었는지 확인해 주세요.";
          pasteErr.hidden = false;
          return;
        }
        if (parsed.type === "space") {
          setSpaceKey(parsed.key, rememberCheck.checked);
          navigateTo("/app");
          return;
        }
        if (parsed.type === "participant" && parsed.roomId) {
          setRoomKey(parsed.roomId, parsed.key, rememberCheck.checked);
          navigateTo(`/r/${encodeURIComponent(parsed.roomId)}/`);
          return;
        }
        pasteErr.textContent = "참가자 열쇠는 방 주소(/r/방번호/#k=...) 전체 링크로 입력해 주세요.";
        pasteErr.hidden = false;
      },
    },
    el("h2", { text: "공간 열쇠로 바로 열기" }),
    el(
      "div",
      { className: "field" },
      el("label", { className: "field-label", for: "paste-key-link", text: "공간 열쇠" }),
      pasteInput,
    ),
    el("label", { className: "check-row" }, rememberCheck, el("span", { text: "이 기기에 열쇠 기억하기 (선택)" })),
    pasteErr,
    el("button", { type: "submit", className: "btn btn-primary btn-block" }, "공간 열기"),
  );

  // 2) 복구 코드로 새 공간 키 받기
  let recoverTurnstile = "";
  const codeInput = el("input", {
    id: "recover-code-input",
    className: "input",
    type: "text",
    autocomplete: "off",
    autocapitalize: "none",
    autocorrect: "off",
    spellcheck: "false",
    placeholder: "복구 코드 1개 입력 (amr_...)",
  });
  const recErr = el("p", { className: "composer-feedback", role: "alert", hidden: true });
  const recBtn = el(
    "button",
    { type: "submit", className: "btn btn-block", disabled: true },
    "복구 코드로 새 열쇠 발급",
  );
  function syncRec() {
    recBtn.disabled = !codeInput.value.trim() || !recoverTurnstile;
  }
  codeInput.addEventListener("input", syncRec);

  const turnstile = createTurnstileControl((tok) => {
    recoverTurnstile = tok;
    syncRec();
  });

  const recoverForm = el(
    "form",
    {
      className: "doc-list",
      onSubmit: async (e) => {
        e.preventDefault();
        if (!codeInput.value.trim() || !recoverTurnstile) return;
        recBtn.disabled = true;
        recErr.hidden = true;
        try {
          const res = await apiRequest("/api/spaces/recover", {
            method: "POST",
            body: { code: codeInput.value.trim(), turnstile: recoverTurnstile },
          });
          codeInput.value = "";
          bumpSessionGen();
          setSpaceKey(res.key, false);
          state.pendingEnrollment = {
            key: res.key,
            recoveryCodes: [],
            isRecovery: true,
            activeParticipants: res.active_participants,
            lossCancelled: res.loss_cancelled === true,
          };
          state.landingStep = "save_key";
          renderLandingPage();
        } catch (err) {
          recErr.textContent = errorMessage(err);
          recErr.hidden = false;
          turnstile.reset();
        }
      },
    },
    el("h2", { text: "열쇠를 잃어버렸나요? (복구 코드 사용)" }),
    el("p", {
      className: "field-hint",
      text: "보관해 둔 복구 코드 1개로 공간 열쇠를 재발급할 수 있습니다. 공간 열쇠와 복구 코드를 모두 잃으면 계정으로 로그인해도 공간을 다시 열 수 없고, 익명 문의로 공간 삭제 요청만 할 수 있습니다. 열쇠·복구 코드·대화 본문은 보내지 마세요.",
    }),
    el(
      "div",
      { className: "field" },
      el("label", { className: "field-label", for: "recover-code-input", text: "복구 코드" }),
      codeInput,
    ),
    turnstile.element,
    el("a", { href: "/feedback", text: "열쇠·복구 코드 분실 삭제 문의" }),
    recErr,
    recBtn,
  );

  return el(
    "div",
    { className: "flow-card" },
    el(
      "div",
      { className: "action-row" },
      el(
        "button",
        {
          type: "button",
          className: "btn btn-ghost",
          onClick: () => {
            state.landingStep = "home";
            renderLandingPage();
          },
        },
        icon("arrowLeft", "icon-sm"),
        "첫 화면",
      ),
    ),
    openForm,
    el("hr", { className: "date-divider" }),
    recoverForm,
  );
}

/** 화면 2 후반: 열쇠 저장 화면 ('저장했어요' 체크 전에는 진행 불가) */
function buildSaveKeyView(enrollment) {
  const keyLink = `${window.location.origin}/app#k=${encodeURIComponent(enrollment.key)}`;
  const copyFeedback = el("p", { className: "field-hint copy-feedback", role: "status", "aria-live": "polite" });
  const copyFeedback2 = el("p", { className: "field-hint copy-feedback", role: "status", "aria-live": "polite" });

  const rememberCheckbox = el("input", { type: "checkbox", checked: isSpaceRemembered() });
  rememberCheckbox.addEventListener("change", () => {
    setSpaceRemember(rememberCheckbox.checked);
  });

  const savedConfirmCheckbox = el("input", { type: "checkbox" });
  const proceedBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-primary btn-block",
      disabled: true,
      onClick: () => {
        if (!savedConfirmCheckbox.checked) return;
        navigateTo("/app");
      },
    },
    "내 공간으로 들어가기",
  );
  savedConfirmCheckbox.addEventListener("change", () => {
    proceedBtn.disabled = !savedConfirmCheckbox.checked;
  });

  // 개편 3차(F17): 복사·저장한 적이 있는지 기억해, 없이 넘어가려 하면 한 번 더 묻는다(완전히 막지는 않는다).
  let keySaved = false;
  let codesSaved = false;
  // 복사 직후 다음 단계를 눌러도, 복사 완료를 기다렸다가 판단한다.
  let pendingCopy = null;
  const codesSection = enrollment.recoveryCodes.length
    ? el(
        "div",
        { className: "doc-list" },
        el("h2", { text: "복구 코드 10개 (1회만 표시)" }),
        el("p", {
          className: "field-hint",
          text: "공간 열쇠를 잃어버렸을 때 한 번씩 써서 새 공간 열쇠를 받을 수 있습니다. 서버에는 해시만 남아 다시 보여 드릴 수 없습니다. 공간 열쇠와 복구 코드를 모두 잃으면 계정으로 로그인해도 공간을 다시 열 수 없고, 공간 삭제 요청만 할 수 있습니다.",
        }),
        el(
          "ol",
          { className: "recovery-grid" },
          ...enrollment.recoveryCodes.map((c, idx) =>
            el(
              "li",
              { className: "recovery-item" },
              el("span", { className: "recovery-num", text: `${idx + 1}.` }),
              el("span", { text: c }),
            ),
          ),
        ),
        el(
          "div",
          { className: "action-row" },
          el(
            "button",
            {
              type: "button",
              className: "btn",
              onClick: () => {
                pendingCopy = (async () => {
                try {
                  await navigator.clipboard.writeText(enrollment.recoveryCodes.join("\n"));
                  codesSaved = true;
                  copyFeedback.textContent = copyFeedback2.textContent = "복구 코드 10개를 클립보드에 복사했습니다.";
                } catch {
                  copyFeedback.textContent = copyFeedback2.textContent = "자동 복사가 제한되었습니다. txt 저장을 이용해 주세요.";
                }
                })();
              },
            },
            icon("copy", "icon-sm"),
            "복구 코드 복사",
          ),
          el(
            "button",
            {
              type: "button",
              className: "btn",
              onClick: () => {
                const body = [
                  `${BRAND_NAME} 복구 코드 (각 코드는 1회용, 타인 공유 금지)`,
                  `발급 시각: ${new Date().toISOString()}`,
                  "",
                  ...enrollment.recoveryCodes.map((c, i) => `${String(i + 1).padStart(2, "0")}. ${c}`),
                  "",
                ].join("\n");
                downloadTextFile("arsen-mailbox-recovery-codes.txt", body);
                codesSaved = true;
                copyFeedback.textContent = copyFeedback2.textContent = "복구 코드 txt 파일을 저장했습니다.";
              },
            },
            icon("download", "icon-sm"),
            "txt 저장",
          ),
        ),
      )
    : null;

  // 단계 나누기: 1 열쇠 저장 → 2 복구 코드 → 3 들어가기(저장 확인은 마지막 단계에서 그대로 받는다)
  const stepNames = ["공간 열쇠 저장", "복구 코드 저장", "들어가기"];
  const stepStatus = el("p", { className: "field-hint save-key-status", role: "status", "aria-live": "polite", tabindex: "-1" });
  const prevBtn = el("button", { type: "button", className: "btn", text: "이전 단계" });
  const nextBtn = el("button", { type: "button", className: "btn btn-primary", text: "다음 단계" });
  // 복사·저장 없이 넘어가려 할 때 한 번 더 묻는 상자. "계속"을 누르면 그대로 넘어간다.
  const skipConfirmText = el("span");
  const skipStayBtn = el("button", { type: "button", className: "btn", text: "돌아가서 저장하기" });
  const skipGoBtn = el("button", { type: "button", className: "btn btn-primary", text: "저장했으니 계속" });
  const skipConfirm = el("div", { className: "banner banner-warn save-key-skip-confirm", role: "alertdialog",
    "aria-label": "저장 확인", hidden: true },
    skipConfirmText,
    el("div", { className: "action-row" }, skipStayBtn, skipGoBtn));
  const keyBox = el("div", { className: "key-box", text: keyLink });
  keyBox.addEventListener("copy", () => { keySaved = true; });
  codesSection?.addEventListener("copy", () => { codesSaved = true; });
  const steps = [
    el("div", { className: "doc-list save-key-step" },
      el("div", { className: "banner banner-warn" },
        el("span", {
          text: "이 공간 열쇠가 공간에 들어가는 유일한 수단입니다. 계정 로그인으로는 열리지 않습니다. 서버는 열쇠 원문을 저장하지 않으므로 지금 복사해 안전한 메모장이나 비밀번호 관리자에 보관하세요.",
        })),
      keyBox,
      enrollment.lossCancelled
        ? el("p", { role: "status", text: "복구 코드로 공간을 복구해 분실 삭제 예약이 자동 취소되었습니다." })
        : null,
      enrollment.activeParticipants > 0
        ? el("p", { className: "banner banner-warn", text: `기존 참가자 열쇠 ${enrollment.activeParticipants}개는 계속 유효합니다. 접근 권한이 걱정된다면 방에서 해당 참가자를 끊어 주세요.` })
        : null,
      el("div", { className: "action-row" },
        el("button", {
          type: "button", className: "btn btn-primary",
          onClick: () => {
            pendingCopy = (async () => {
            try {
              await navigator.clipboard.writeText(keyLink);
              keySaved = true;
              copyFeedback.textContent = "공간 열쇠를 복사했습니다.";
            } catch {
              copyFeedback.textContent = "자동 복사가 되지 않았습니다. 위 상자의 주소를 직접 선택해 복사하세요.";
            }
            })();
          },
        }, icon("copy", "icon-sm"), "공간 열쇠 복사")),
      copyFeedback,
      el("label", { className: "check-row" }, rememberCheckbox,
        el("span", { text: "이 기기 브라우저에 열쇠 기억하기 (공용 기기에서는 끄세요)" }))),
    el("div", { className: "doc-list save-key-step" },
      codesSection, copyFeedback2, codesSection ? null : el("p", { className: "field-hint",
        text: "이번 발급에는 새 복구 코드가 없습니다. 전에 저장해 둔 복구 코드가 남아 있는지 확인하세요." })),
    el("div", { className: "doc-list save-key-step" },
      el("div", { className: "doc-list" },
        el("h3", { text: "홈 화면 추가 안내" }),
        buildHomeInstallGuide()),
      el("label", { className: "check-row" }, savedConfirmCheckbox,
        el("strong", { text: "공간 열쇠와 복구 코드를 안전한 곳에 저장했어요" })),
      proceedBtn),
  ];
  let stepIndex = 0;
  function syncStep(focusStatus = false) {
    steps.forEach((step, i) => { step.hidden = i !== stepIndex; });
    stepStatus.textContent = `${stepIndex + 1} / ${steps.length} 단계 · ${stepNames[stepIndex]}`;
    prevBtn.hidden = stepIndex === 0;
    nextBtn.hidden = stepIndex === steps.length - 1;
    skipConfirm.hidden = true;
    if (focusStatus) stepStatus.focus({ preventScroll: false });
  }
  function advance() {
    stepIndex = Math.min(steps.length - 1, stepIndex + 1);
    syncStep(true);
  }
  prevBtn.addEventListener("click", () => { stepIndex = Math.max(0, stepIndex - 1); syncStep(true); });
  nextBtn.addEventListener("click", async () => {
    if (pendingCopy) { await pendingCopy.catch(() => {}); pendingCopy = null; }
    const unsaved = stepIndex === 0 ? !keySaved
      : stepIndex === 1 && codesSection ? !codesSaved : false;
    if (!unsaved) { advance(); return; }
    skipConfirmText.textContent = stepIndex === 0
      ? "아직 공간 열쇠를 복사하지 않았어요. 이 화면을 벗어나면 다시 볼 수 없습니다. 정말 다음으로 넘어갈까요?"
      : "아직 복구 코드를 복사하거나 저장하지 않았어요. 이 화면을 벗어나면 다시 볼 수 없습니다. 정말 다음으로 넘어갈까요?";
    skipConfirm.hidden = false;
    skipStayBtn.focus({ preventScroll: false });
  });
  skipStayBtn.addEventListener("click", () => {
    skipConfirm.hidden = true;
    steps[stepIndex].querySelector("button")?.focus({ preventScroll: false });
  });
  skipGoBtn.addEventListener("click", advance);
  syncStep();

  return el(
    "section",
    { className: "flow-card save-key-card", "aria-labelledby": "save-key-heading" },
    el("h1", {
      id: "save-key-heading",
      text: enrollment.isRecovery ? "새 열쇠가 발급되었습니다" : "공간 열쇠와 복구 코드를 저장하세요",
    }),
    stepStatus,
    steps,
    skipConfirm,
    el("div", { className: "action-row save-key-nav" }, prevBtn, nextBtn),
  );
}

/* =========================================================================
   화면 3 · 4 · 5 · 7 · 8: 공간 주인 앱 (/app)
   ========================================================================= */
function currentRoom() {
  return state.rooms.find((r) => r.room_id === state.currentRoomId) || null;
}

function isRoomArchived(id) {
  return state.ownerWorkspace?.archived.has(id) ?? false;
}

function captureOwnerRoomView(captureScroll = true) {
  if (isClearingDevice()) return;
  const workspace = state.ownerWorkspace;
  const id = state.currentRoomId;
  const input = document.getElementById("composer-textarea");
  if (!workspace || state.route !== "app" || !id || !input) return;
  const box = document.getElementById("messages-scroll-box");
  const previous = workspace.views.get(id);
  let scroll = previous?.scroll ?? null;
  if (captureScroll && box?.clientHeight && state.historyOpened && !state.restoreRoomView) {
    scroll = null;
    if (box.scrollHeight - box.clientHeight - box.scrollTop >= 64) {
      const top = box.getBoundingClientRect().top;
      const row = [...box.querySelectorAll("[data-message-id]")].find(item => item.getBoundingClientRect().bottom > top);
      scroll = { top: box.scrollTop, id: Number(row?.dataset.messageId), offset: (row?.getBoundingClientRect().top ?? top) - top };
    }
  }
  workspace.views.set(id, {
    text: input.value, start: input.selectionStart, end: input.selectionEnd,
    reply: (state.replyTo?.thread ? null : state.replyTo?.id) ?? state.restoreRoomView?.reply ?? null, scroll,
  });
  if (state.imageDraft) workspace.attachments.set(id, state.imageDraft.blob);
  else workspace.attachments.delete(id);
  saveOwnerRoomViews(workspace);
}

window.addEventListener("pagehide", captureOwnerRoomView);

function restoreOwnerRoomView(box) {
  const pending = state.restoreRoomView;
  if (!pending || !state.historyOpened) return false;
  const { scroll, reply } = pending;
  if (reply && !state.replyTo) {
    state.replyTo = state.messages.find(message => message.id === reply) ?? null;
    syncReplyBar();
  }
  if (!scroll) {
    state.restoreRoomView = null;
    return false;
  }
  const row = Number.isSafeInteger(scroll.id) && box.querySelector(`[data-message-id="${scroll.id}"]`);
  if (row) {
    box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - scroll.offset;
  } else {
    box.scrollTop = Number.isFinite(scroll.top) ? scroll.top : box.scrollHeight;
    // shortcut: restore up to two older pages, use the saved offset if the anchor is farther back.
    if (scroll.id < state.messages[0]?.id && state.historyBefore !== null && !state.historyError && (pending.pages ?? 0) < 2) {
      pending.pages = (pending.pages ?? 0) + 1;
      queueMicrotask(() => {
        if (state.restoreRoomView === pending) void loadOlderMessages();
      });
      return true;
    }
  }
  state.restoreRoomView = null;
  return true;
}

function currentParticipants() {
  const room = state.route === "guest" ? state.guestRoomId : state.currentRoomId;
  return state.participantsByRoom.get(room) || [];
}

function clearAvatarUrls() {
  for (const avatar of state.avatarUrls.values()) URL.revokeObjectURL(avatar);
  state.avatarUrls.clear();
  state.avatarPending.clear();
}

function storeRoster(roomId, members) {
  const roster = members.map(p => ({ ...p, displayName: p.name,
    statusLabel: statusOptions.find(([key]) => key === assistantStatus(p))?.[1] }));
  const groups = new Map();
  for (const p of roster) {
    if (p.kind !== "assistant" || p.is_owner || p.revoked) continue;
    const key = p.name.normalize("NFC").toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  for (const peers of groups.values()) {
    if (peers.length < 2) continue;
    peers.sort(byMemberName).forEach((p, index) => {
      p.nameSuffix = " · " + (index + 1);
      p.displayName = p.name + p.nameSuffix;
    });
  }
  state.participantsByRoom.set(roomId, roster);
  const live = new Set([...state.participantsByRoom.values()].flatMap((rows) => rows.map((p) => p.avatar_rev)));
  for (const [rev, src] of state.avatarUrls) {
    if (!live.has(rev)) {
      URL.revokeObjectURL(src);
      state.avatarUrls.delete(rev);
    }
  }
}

function profileWithAvatar(p) {
  return p ? { ...p, avatarUrl: state.avatarUrls.get(p.avatar_rev) } : null;
}

function loadRosterAvatars(roomId, members, spaceKey, participantKey = null) {
  const needed = [...new Set(members.map((p) => p.avatar_rev))].filter((rev) => rev && !state.avatarUrls.has(rev));
  const awaiting = needed.map((rev) => state.avatarPending.get(rev)).filter(Boolean);
  const revisions = needed.filter((rev) => !state.avatarPending.has(rev));
  if (!revisions.length) return Promise.all(awaiting);
  const gen = state.sessionGen;
  const view = state.roomGen;
  const request = apiRequest(`/api/rooms/${encodeURIComponent(roomId)}/avatars?versions=${revisions.join(",")}`, { spaceKey, participantKey })
    .then(({ avatars }) => {
      if (gen !== state.sessionGen || (participantKey && view !== state.roomGen)) return;
      const live = new Set([...state.participantsByRoom.values()].flatMap((rows) => rows.map((p) => p.avatar_rev)));
      for (const { revision, webp } of avatars) {
        if (!live.has(revision) || !revisions.includes(revision)) continue;
        const bytes = Uint8Array.from(atob(webp), (c) => c.charCodeAt(0));
        state.avatarUrls.set(revision, URL.createObjectURL(new Blob([bytes], { type: "image/webp" })));
      }
      syncDynamicConversationUI();
    }).catch((err) => {
      if (gen === state.sessionGen && (!participantKey || view === state.roomGen) && isAuthRefusal(err)) {
        handleDefinitiveAuthRefusal(err, Boolean(participantKey));
      }
    }).finally(() => {
      for (const rev of revisions) if (state.avatarPending.get(rev) === request) state.avatarPending.delete(rev);
    });
  revisions.forEach((rev) => state.avatarPending.set(rev, request));
  return Promise.all([...awaiting, request]);
}

async function loadSpaceBootstrap() {
  const spaceKey = getSpaceKey();
  if (!spaceKey) {
    renderApp();
    return;
  }
  const sGen = state.sessionGen;
  const routeGen = state.roomGen;
  const linkedRoom = /^\/app\/([\w-]+)\/?$/.exec(window.location.pathname)?.[1];
  try {
    const [meData, roomsData] = await Promise.all([
      apiRequest("/api/me", { spaceKey }),
      apiRequest("/api/rooms", { spaceKey }),
    ]);
    if (sGen !== state.sessionGen || routeGen !== state.roomGen) return;
    if (typeof meData.space_id === "string" && state.ownerWorkspace?.id !== meData.space_id) {
      state.ownerWorkspace = loadOwnerWorkspace(meData.space_id, false);
      state.membersExpanded = state.ownerWorkspace.membersOpen;
    }
    state.meInfo = meData;
    state.meLoadError = "";
    state.lossState = meData.loss_state;
    state.ownerKeyVerified = true;
    if (Object.hasOwn(meData, "retention_days")) {
      state.retentionDays = meData.retention_days;
      state.retentionRevision = meData.retention_revision;
    }
    state.rooms = Array.isArray(roomsData.rooms) ? roomsData.rooms : [];
    state.roomsFailure = null;
    state.statusBanner = null;

    const original = state.currentRoomId;
    const visible = state.rooms.filter(r => !isRoomArchived(r.room_id));
    const available = visible.find(r => r.room_id === linkedRoom)
      ?? visible.find(r => r.room_id === original)
      ?? visible.find(r => r.room_id === state.ownerWorkspace?.active) ?? visible[0];
    if (linkedRoom && !state.rooms.some(r => r.room_id === linkedRoom)) {
      state.currentRoomId = "";
      state.statusBanner = { kind: "warn", text: "이 방에 접근할 수 없습니다." };
    } else {
      state.currentRoomId = available?.room_id ?? "";
    }
    if (state.ownerWorkspace) {
      if (original !== state.currentRoomId || !state.historyOpened) {
        const saved = state.ownerWorkspace.views.get(state.currentRoomId);
        state.restoreRoomView = saved ? { ...saved } : null;
      }
      state.ownerWorkspace.active = state.currentRoomId;
      saveOwnerLayout(state.ownerWorkspace);
    }

    for (const r of state.rooms) {
      if (!state.participantsByRoom.has(r.room_id) && Array.isArray(r.participants)) storeRoster(r.room_id, r.participants);
      loadRosterAvatars(r.room_id, (state.participantsByRoom.get(r.room_id) ?? []).slice(0, 5), spaceKey);
    }
    renderApp();
    if (pendingRoomGift && state.route === "app") {
      const token = pendingRoomGift;
      pendingRoomGift = null;
      showIncomingGift(token, sGen, spaceKey);
    }
    if (state.currentRoomId) {
      await pollCurrentRoom(true);
    }
  } catch (err) {
    if (sGen !== state.sessionGen || routeGen !== state.roomGen) return;
    if (isAuthRefusal(err)) {
      handleDefinitiveAuthRefusal(err, false);
      return;
    }
    state.roomsFailure = roomListFailure(err);
    state.statusBanner = { kind: "warn", text: errorMessage(err) };
    renderApp();
  }
}

function resetRoomView(roomId) {
  bumpRoomGen();
  resetImages();
  stopTimers();
  state.currentRoomId = roomId;
  state.messages = [];
  state.questions.clear();
  state.notificationsArmed = false;
  resetHistory();
  state.guestMeta = { roomName: "", meName: "", meId: "" };
  state.memberFilter = "all";
  state.statusFilter = "all";
  state.sortByStatus = false;
  state.compactMembers = false;
  state.expandedMsgIds.clear();
  state.replyTo = null;
  const saved = state.ownerWorkspace?.views.get(roomId);
  state.restoreRoomView = saved ? { ...saved } : null;
  const blob = state.ownerWorkspace?.attachments.get(roomId);
  if (blob) state.imageDraft = { blob, url: URL.createObjectURL(blob) };
  state.settingsOpen = false;
  state.dashboardOpen = false;
  state.dashboardFocus = null;
}

async function selectRoom(roomId) {
  if (roomId && (!state.rooms.some(r => r.room_id === roomId) || isRoomArchived(roomId))) return;
  if (state.currentRoomId === roomId && !state.settingsOpen) {
    thread?.close();
    closeRoomDrawer(document.getElementById("rooms-drawer"));
    if (state.dashboardOpen) document.querySelector('[data-mailbox-view="chat"]')?.click();
    else document.getElementById("main-focus")?.focus({ preventScroll: true });
    return;
  }
  captureOwnerRoomView();
  closeRoomDrawer(document.getElementById("rooms-drawer"));
  resetRoomView(roomId);
  if (state.ownerWorkspace) {
    state.ownerWorkspace.active = roomId;
    saveOwnerLayout(state.ownerWorkspace);
  }
  window.history.replaceState(null, "", roomId ? `/app/${encodeURIComponent(roomId)}/` : "/app/");
  state.statusBanner = null;
  state.welcomeRoomId = "";
  renderApp();
  document.getElementById("main-focus")?.focus({ preventScroll: true });
  if (roomId) await pollCurrentRoom(true);
}

function setRoomArchived(roomId, archived) {
  const workspace = state.ownerWorkspace;
  if (!workspace || !state.rooms.some(r => r.room_id === roomId)) return;
  if (archived) {
    workspace.archived.add(roomId);
    workspace.groups.archive = true;
  } else {
    workspace.archived.delete(roomId);
    workspace.groups.open = true;
  }
  saveOwnerLayout(workspace);
  void selectRoom(archived ? state.rooms.find(r => !isRoomArchived(r.room_id))?.room_id ?? "" : roomId);
}

function invalidateDeletedHistory() {
  chatActionRevision += 1;
  bumpRoomGen();
  resetHistory();
  state.messages = [];
  state.questions.clear();
  state.replyTo = null;
  state.restoreRoomView = null;
  imageViewer.clear();
  for (const room of state.rooms) {
    room.last_message = null;
    room.last_message_image = false;
  }
  roomPreviewVersion++;
  syncDynamicConversationUI();
}

async function pollCurrentRoom(initial = false, refreshOverview = false) {
  stopTimers();
  if (entryCandidate || sharedInvite) return;
  const isGuest = state.route === "guest";
  const roomId = isGuest ? state.guestRoomId : state.currentRoomId;
  const spaceKey = isGuest ? null : getSpaceKey();
  const participantKey = isGuest ? getRoomKey(roomId) : null;

  if (!roomId || (!spaceKey && !participantKey)) return;
  if (document.hidden || (!initial && !document.hasFocus() && state.historyOpened) || state.settingsOpen || state.dashboardOpen || clearingView === state.roomGen) return;

  const sGen = state.sessionGen;
  const rGen = state.roomGen;
  const actionsRevision = chatActionRevision;
  const opening = initial || !state.historyOpened;
  let retryAfter = 0;

  try {
    let query = opening ? "latest=1" : `since=${state.lastMessageId}`;
    if (!isGuest || state.guestMeta.kind !== "assistant")
      query += `&reactions_for=${opening ? "" : state.messages.slice(-30).map((m) => m.id).join(",")}`;
    const msgPromise = apiRequest(
      `/api/rooms/${encodeURIComponent(roomId)}/messages?${query}`,
      { spaceKey, participantKey },
    );
    const idle = Date.now() - state.lastInputAt >= IDLE_THRESHOLD_MS;
    const overviewInterval = idle ? POLL_OVERVIEW_IDLE_MS : POLL_OVERVIEW_ACTIVE_MS;
    const loadOverview = opening || refreshOverview || Date.now() - state.lastOverviewAt >= overviewInterval;
    const previewVersion = roomPreviewVersion;
    const extraPromises = loadOverview
      ? [
          apiRequest(`/api/rooms/${encodeURIComponent(roomId)}/participants`, { spaceKey, participantKey })
            .catch((err) => { if (!isGuest) throw err; return null; }),
          ...(!isGuest ? [apiRequest("/api/rooms", { spaceKey })] : []),
        ]
      : [];

    const [msgData, partData, roomsData] = await Promise.all([msgPromise, ...extraPromises]);
    // 보안 수칙 2: 거절·키 교체·방 변경 전에 시작된 늦은 응답은 즉시 폐기
    if (sGen !== state.sessionGen || rGen !== state.roomGen) return;
    state.byokRoom = roomId;
    state.byokProviders = msgData.room?.byok_providers ?? [];
    state.imageUploads = msgData.image_uploads === true;
    state.imageMaxBytes = msgData.image_max_bytes;
    state.imageMaxEdge = msgData.image_max_edge;
    if (Object.hasOwn(msgData, "retention_days") &&
        (msgData.retention_days !== state.retentionDays || msgData.retention_revision !== state.retentionRevision)) {
      state.retentionDays = msgData.retention_days;
      state.retentionRevision = msgData.retention_revision;
      if (!opening) {
        invalidateDeletedHistory();
        return pollCurrentRoom(true, true);
      }
      state.historyRequest = null;
      state.replyTo = null;
      imageViewer.clear();
    }
    state.lossState = msgData.loss_state;
    if (Number.isSafeInteger(msgData.room?.image_revision)) {
      const changed = state.imageRevision !== null && state.imageRevision !== msgData.room.image_revision;
      state.imageRevision = msgData.room.image_revision;
      if (changed) {
        imageViewer.clear();
        if (!initial) return pollCurrentRoom(true);
      }
    }

    if (isGuest) {
      state.guestMeta = {
        roomName: msgData?.room?.name || roomId,
        conversation: msgData?.room?.conversation,
        meName: msgData?.me?.name || "",
        meId: msgData?.me?.id || "",
        kind: msgData?.me?.kind,
        searchAfterId: msgData?.me?.search_after_id,
      };
    }
    if (loadOverview) {
      state.lastOverviewAt = Date.now();
      if (Array.isArray(partData?.participants)) {
        storeRoster(roomId, partData.participants);
        loadRosterAvatars(roomId, partData.participants, spaceKey, participantKey);
      }
      if (previewVersion === roomPreviewVersion && Array.isArray(roomsData?.rooms)) {
        state.rooms = roomsData.rooms;
      }
    }

    const incoming = Array.isArray(msgData?.messages) ? msgData.messages : [];
    let newMessages = [];
    if (opening) {
      resetHistory();
      state.historyOpened = true;
      state.historyBefore = Number.isSafeInteger(msgData.previous) && msgData.previous > 0 ? msgData.previous : null;
      state.questions.clear();
      state.messages = filterFreshMessages(incoming, nowSeconds(), state.retentionDays);
      state.lastMessageId = state.messages.reduce((mx, m) => Math.max(mx, Number(m.id) || 0), 0);
    } else {
      const existingIds = new Set(state.messages.map((m) => m.id));
      for (const m of incoming) {
        if (Number.isFinite(m.id) && !existingIds.has(m.id)) {
          state.messages.push(m);
          newMessages.push(m);
          existingIds.add(m.id);
          if (m.id > state.lastMessageId) state.lastMessageId = m.id;
        }
      }
    }
    if (Number.isSafeInteger(msgData.next) && msgData.next > state.lastMessageId) state.lastMessageId = msgData.next;
    state.historyCatchingUp = msgData.more === true;
    if (actionsRevision === chatActionRevision) chatActions.merge(msgData.chat_actions);
    pruneExpiredMessagesNow();
    mergeQuestionStates(msgData.questions);
    mergeQuestionProgress(msgData.progress);
    // 승인 카드 답할 사람은 actions가 없어도 글 목록의 room 값으로 읽는다(계약: 사람이 읽으면 항상 들어옴).
    if (msgData.room && Object.hasOwn(msgData.room, "approver_participant_id"))
      state.roomApprover = { room: roomId, id: msgData.room.approver_participant_id };
    if (Array.isArray(msgData.actions)) {
      state.roomActions = mergeRoomActions(roomId, msgData.actions);
      state.roomActionsRoom = roomId;
      state.roomMeId = msgData.me?.id ?? null;
      paintRoomCards();
    }
    if (state.retentionDays !== null) {
      const cutoff = nowSeconds() - state.retentionDays * 86400;
      for (const [id, rows] of state.questions) {
        if (rows.values().next().value.asked_at <= cutoff) state.questions.delete(id);
      }
    }
    if (!opening && state.notificationsArmed) {
      const tracked = new Set(state.questions.keys());
      for (const rows of state.questions.values()) {
        for (const target of rows.values()) if (target.reply_id !== null) tracked.add(target.reply_id);
      }
      const accepted = new Set((msgData.questions ?? []).map((q) => q.reply_id));
      const replies = newMessages.filter((m) => m.sender_kind === "assistant" && !m.relayed_for && m.reply_to &&
        (!tracked.has(m.reply_to) || accepted.has(m.id)));
      if (replies.length) notifyAssistantReply(roomId, replies.at(-1).id);
    }
    if (newMessages.length) state.lastInputAt = Date.now();
    if (!msgData.more) {state.notificationsArmed = true; alerts.seen();}

    state.offline = false;
    state.statusBanner = null;
    syncDynamicConversationUI(newMessages.length <= 2 ? newMessages : []);
  } catch (err) {
    if (sGen !== state.sessionGen || rGen !== state.roomGen) return;

    // 보안 수칙 1: HTTP 401/403은 본문 형식과 무관하게 즉시 확정 거절·전체 파기
    if (isAuthRefusal(err)) {
      handleDefinitiveAuthRefusal(err, isGuest);
      return;
    }
    if (err?.code === "not_found") {
      wipeCurrentRoomCache(err);
      renderApp();
      return;
    }

    // 보안 수칙 3: 폴링이 실패해도 30일 지난 글은 즉시 비운다
    pruneExpiredMessagesNow();
    state.offline = err?.code === "offline";
    if (["rate_limited", "space_day_quota", "service_day_quota"].includes(err?.code)) retryAfter = err.retryAfter || 0;
    state.statusBanner = {
      kind: err?.code === "offline" ? "warn" : "danger",
      text: errorMessage(err),
    };
    syncDynamicConversationUI();
  }

  if (sGen === state.sessionGen && rGen === state.roomGen && !document.hidden) {
    scheduleNextPoll(retryAfter * 1000);
  }
}

function mergeQuestionStates(questions, keepKnown = false) {
  for (const q of questions ?? []) {
    const participants = state.questions.get(q.question_id) ?? new Map();
    if (!keepKnown || !participants.has(q.participant_id)) participants.set(q.participant_id, q);
    state.questions.set(q.question_id, participants);
  }
}

// 539: open questions an assistant started, or whose server BYOK call is pending or failed. The server sends every
// open target that has such a fact; a target it leaves out keeps what was already known (the answer arrives with the
// question states). Only questions this page has loaded are updated.
function mergeQuestionProgress(rows) {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    const targets = state.questions.get(row?.question_id);
    const known = targets?.get(row.participant_id);
    if (!known || known.reply_id != null) continue;
    const started_at = Number.isSafeInteger(row.started_at) ? row.started_at : known.started_at ?? null;
    const attempt = typeof row.attempt === "string" ? row.attempt : known.attempt ?? null;
    if (started_at !== known.started_at || attempt !== known.attempt) targets.set(row.participant_id, { ...known, started_at, attempt });
  }
}

// 539 (나): approval cards of the open room. The answer goes to the server, which decides whether this person may give it.
const actionRefusals = {
  forbidden: "지정 승인자만 답할 수 있습니다.", action_decided: "이미 답한 카드입니다.", action_expired: "시간이 지나 만료된 카드입니다.",
  policy_changed: "카드가 바뀌었습니다. 다시 확인해 주세요.", rate_limited: "잠시 뒤에 다시 눌러 주세요.",
};
function paintRoomCards() {
  const isGuest = state.route === "guest";
  const roomId = isGuest ? state.guestRoomId : state.currentRoomId;
  if (!roomId) return;
  const names = new Map(currentParticipants().map(p => [p.participant_id, p.displayName || p.name]));
  renderRoomCards({
    actions: state.roomActionsRoom === roomId ? state.roomActions ?? [] : [], meId: state.roomMeId, names,
    decide: async (card, decision) => {
      const generation = state.sessionGen;
      try {
        const result = await apiRequest(`/api/rooms/${encodeURIComponent(roomId)}/actions/${card.id}/decide`, {
          method: "POST", ...(isGuest ? { participantKey: getRoomKey(roomId) } : { spaceKey: getSpaceKey() }),
          body: { decision, revision: card.revision, target_hash: card.target_hash },
        });
        if (generation === state.sessionGen && state.roomActionsRoom === roomId) state.roomActions = mergeRoomActions(roomId, [result.action]);
      } catch (err) {
        throw new Error(actionRefusals[err?.code] || "답을 보내지 못했습니다.");
      } finally {
        if (generation === state.sessionGen) queueMicrotask(paintRoomCards);
      }
    },
  });
}

async function loadOlderMessages() {
  const before = state.historyBefore;
  if (before === null || state.historyRequest || state.settingsOpen || state.dashboardOpen || document.hidden) return;
  const isGuest = state.route === "guest";
  const roomId = isGuest ? state.guestRoomId : state.currentRoomId;
  const spaceKey = isGuest ? null : getSpaceKey();
  const participantKey = isGuest ? getRoomKey(roomId) : null;
  if (!roomId || (!spaceKey && !participantKey)) return;
  const request = {};
  const actionsRevision = chatActionRevision;
  state.historyRequest = request;
  state.historyError = "";
  const redraw = (prepend = false) => {
    const box = document.getElementById("messages-scroll-box");
    if (box && !state.dashboardOpen) renderMessagesTimeline(box, prepend);
    const summary = document.getElementById("room-summary");
    if (summary) renderRoomSummary(summary);
    renderChatPin();
    conversationTools?.refresh();
  };
  redraw();
  let prepended = false;
  try {
    const data = await apiRequest(`/api/rooms/${encodeURIComponent(roomId)}/messages?before=${before}&reactions_for=`, { spaceKey, participantKey });
    if (state.historyRequest !== request) return;
    if (data.retention_revision !== undefined && data.retention_revision !== state.retentionRevision) {
      invalidateDeletedHistory();
      return pollCurrentRoom(true, true);
    }
    const cursor = data.previous ?? null;
    if (cursor !== null && (!Number.isSafeInteger(cursor) || cursor < 1 || cursor >= before)) throw new Error("invalid history cursor");
    const known = new Set(state.messages.map((m) => m.id));
    const older = (data.messages ?? []).filter((m) => m.id < before && !known.has(m.id));
    state.messages = filterFreshMessages([...older, ...state.messages], nowSeconds(), state.retentionDays);
    state.historyBefore = cursor;
    mergeQuestionStates(data.questions, true);
    if (actionsRevision === chatActionRevision) chatActions.merge(data.chat_actions);
    prepended = older.length > 0;
  } catch (err) {
    if (state.historyRequest !== request) return;
    if (isAuthRefusal(err)) return handleDefinitiveAuthRefusal(err, isGuest);
    if (err?.code === "not_found") {
      wipeCurrentRoomCache(err);
      return renderApp();
    }
    state.historyError = errorMessage(err);
  } finally {
    if (state.historyRequest === request) {
      state.historyRequest = null;
      redraw(prepended);
    }
  }
}

function observeHistoryScroll(box) {
  let top = box.scrollTop;
  box.addEventListener("scroll", () => {
    const current = box.scrollTop;
    const reachedTop = current <= 48 && current < top;
    top = current;
    if (reachedTop && !state.historyError) void loadOlderMessages();
  }, { passive: true });
}

/** 보이는 동안 입력이나 새 글 후 5초, 30초 동안 조용하면 60초, 숨으면 멈춤. */
function scheduleNextPoll(minDelay = 0) {
  stopTimers();
  if (entryCandidate || sharedInvite) return;
  if (document.hidden || state.settingsOpen || state.dashboardOpen || state.offline || clearingView === state.roomGen) return;
  const idleMs = Date.now() - state.lastInputAt;
  const delay = idleMs >= IDLE_THRESHOLD_MS ? POLL_IDLE_MS : POLL_ACTIVE_MS;
  state.pollTimer = window.setTimeout(() => {
    state.pollTimer = null;
    pollCurrentRoom(false);
  }, Math.max(delay, minDelay));
}

// 입력 활동·가시성·온오프라인·30일 주기 청소 이벤트
for (const ev of ["keydown", "pointerdown", "input"]) {
  window.addEventListener(
    ev,
    () => {
      const wasIdle = Date.now() - state.lastInputAt >= IDLE_THRESHOLD_MS;
      state.lastInputAt = Date.now();
      if (wasIdle && (state.route === "app" || state.route === "guest") && !document.hidden) {
        scheduleNextPoll();
      }
    },
    { passive: true },
  );
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopTimers();
    return;
  }
  // 보안 수칙 3: 화면에 다시 돌아왔을 때 네트워크 응답 전이라도 30일 지난 글을 즉시 지운다
  if (pruneExpiredMessagesNow()) {
    syncDynamicConversationUI();
  }
  refreshLiveCheckNodes(document);
  if (state.route === "app" || state.route === "guest") {
    pollCurrentRoom(false);
  }
});

window.addEventListener("focus", () => {
  if (pruneExpiredMessagesNow()) {
    syncDynamicConversationUI();
  }
  refreshLiveCheckNodes(document);
  if (!state.pollTimer && !document.hidden && (state.route==="guest" || state.route==="app")) scheduleNextPoll();
});

window.addEventListener("online", () => {
  state.offline = false;
  state.statusBanner = null;
  if (state.route === "app" || state.route === "guest") {
    pollCurrentRoom(false);
  }
});

window.addEventListener("offline", () => {
  state.offline = true;
  stopTimers();
  pruneExpiredMessagesNow();
  state.statusBanner = { kind: "warn", text: errorMessage({ code: "offline" }) };
  syncDynamicConversationUI();
});

state.expirySweepTimer = window.setInterval(() => {
  if (!document.hidden && pruneExpiredMessagesNow()) {
    syncDynamicConversationUI();
  }
}, 60000);

// 네트워크 재조회 없이 참가자 최근 확인·다음 예정 경과 분만 클라이언트에서 15초마다 생생히 갱신
window.setInterval(() => {
  if (!document.hidden) {
    refreshLiveCheckNodes(document);
  }
}, 15000);

/* =========================================================================
   대화 목록·방 카드·참가자 패널 부분 갱신 (입력 포커스 보존)
   ========================================================================= */
let openOffice = null;

function roomSpaceEntry(roomId, guest) {
  const session = state.sessionGen, view = state.roomGen;
  const mount = document.createComment("공간 보기");
  const entry = el("section", { className: "room-space-entry" });
  const current = () => entry.isConnected && session === state.sessionGen && view === state.roomGen &&
    roomId === (guest ? state.guestRoomId : state.currentRoomId);
  const auth = () => guest ? { participantKey: getRoomKey(roomId) } : { spaceKey: getSpaceKey() };
  const roomPath = "/api/rooms/" + encodeURIComponent(roomId);
  const failure = err => {
    if (current() && isAuthRefusal(err)) handleDefinitiveAuthRefusal(err, guest);
    return errorMessage(err);
  };
  const entryButton = el("button", { type: "button", className: "btn btn-sm room-space-main-action", text: "공간 보기",
    "aria-expanded": "false", onClick: () => {
      if (!current()) return;
      if (openOffice?.entry === entry) {
        openOffice.close(); entryButton.focus({ preventScroll: true }); return;
      }
      open();
    } });
  // 개편 3차: 휴대폰에서는 공간 보기 단추가 메뉴 안에, PC에서는 위쪽 줄에 있다.
  // 연 뒤 화면 크기가 바뀌어도 닫을 때 지금 크기에 맞는 자리로 돌아간다.
  function entryHost(fallback) {
    const mobile = window.matchMedia("(max-width: 960px), (max-height: 500px) and (max-width: 1100px)").matches;
    const host = mobile
      ? document.querySelector(".menu-space-slot")
      : document.querySelector(".chat-pane .chat-header-right, .guest-shell .chat-header-right");
    return host?.isConnected ? host : fallback;
  }
  async function open() {
      if (!current() || entryButton.disabled || openOffice?.entry === entry) return;
      entryButton.disabled = true;
      const toolbar = entry.parentElement;
      try {
        const { mountSpace } = await import("../space/room-gait-cb69c4b5.js?v=2.17.0&document-cards=1&ux=535&hierarchy=1");
        if (!current()) return;
        openOffice?.close();
        thread?.close();
        document.querySelector('.room-tools-toggle[aria-expanded="true"]')?.click();
        const timeline = document.getElementById("messages-scroll-box");
        const position = timeline.scrollTop;
        const pinned = timeline.scrollHeight - timeline.clientHeight - position < 3;
        mount.after(entry);
        const office = mountSpace(entry, {
          guest, failure, roomId, preferences: roomSpaceView(roomId),
          remember: choice => saveSpaceChoice(roomId, choice),
          themeAuth: auth,

          members: () => currentParticipants(),
          questions: () => state.questions,
          actions: () => state.roomActionsRoom === roomId ? state.roomActions ?? [] : [],
          title: () => guest ? "" : currentRoom()?.name ?? "",
          calling: () => (guest ? state.guestMeta.conversation : currentRoom()?.conversation)?.mode ?? null,
          viewer: () => guest ? state.guestMeta.meId : currentParticipants().find(p => p.is_owner)?.participant_id,
          // The full-screen office writes in the same room draft as the composer under it.
          draft: {
            read: () => current() ? document.getElementById("composer-textarea")?.value ?? "" : "",
            write: text => {
              const input = current() && document.getElementById("composer-textarea");
              if (!input || input.value === text) return;
              input.value = text;
              input.dispatchEvent(new Event("input", { bubbles: true }));
              captureOwnerRoomView(false);
            },
            // After a send from the office, only the text that was sent is cleared. A draft written since then stays,
            // whether the office is still open, was closed, or the person has moved to another room.
            sent: text => {
              if (current()) {
                const input = document.getElementById("composer-textarea");
                if (!input || input.value.trim() !== text) return;
                input.value = "";
                input.dispatchEvent(new Event("input", { bubbles: true }));
                captureOwnerRoomView(false);
                return;
              }
              const workspace = !guest && state.ownerWorkspace, saved = workspace?.views.get(roomId);
              if (saved?.text.trim() !== text) return;
              workspace.views.set(roomId, { ...saved, text: "" });
              saveOwnerRoomViews(workspace);
            },
          },
          messages: () => filterFreshMessages(state.messages, nowSeconds(), state.retentionDays),
          more: () => state.historyBefore !== null,
          older: loadOlderMessages,
          post: async text => {
            if (!current()) throw new Error("room changed");
            await apiRequest(roomPath + "/messages", { ...auth(), method: "POST", body: { text } });
            if (current()) await pollCurrentRoom(false);
          },
          file: async id => {
            if (!current()) throw new Error("room changed");
            const blob = await apiRequest(roomPath + "/image/" + id, { ...auth(), asBlob: true });
            if (current()) return blob;
          },
          uploadImage: () => { if (current()) document.querySelector('.composer input[type="file"],input[type="file"][accept*="image"]')?.click(); },
          imageUploads: () => state.imageUploads,
          toggle: guest ? null : async (id, enabled) => {
            if (!current()) throw new Error("room changed");
            await apiRequest(roomPath + "/participants/" + encodeURIComponent(id), {
              ...auth(), method: "PATCH", body: { assistant_enabled: enabled },
            });
            if (!current()) return;
            const roster = await apiRequest(roomPath + "/participants", auth());
            if (current()) { storeRoster(roomId, roster.participants); syncDynamicConversationUI(); }
          },
        });
        openOffice = { entry, refresh: office.refresh, toggle: office.toggle, close() {
          document.removeEventListener("keydown", closeWithEscape);
          openOffice = null; office.close();
          entryHost(toolbar).prepend(entry);
          timeline.scrollTop = pinned ? timeline.scrollHeight : position;
          const box = document.getElementById("desktop-members-box"); if (box) renderDesktopMembersList(box);
          entryButton.textContent = "공간 보기"; entryButton.setAttribute("aria-expanded", "false");
        } };
        const box = document.getElementById("desktop-members-box"); if (box) renderDesktopMembersList(box);
        document.addEventListener("keydown", closeWithEscape);
        entryButton.textContent = "공간 닫기"; entryButton.setAttribute("aria-expanded", "true");
      } catch (err) { if (current()) { entryHost(toolbar).prepend(entry); entryButton.textContent = "공간 다시 열기"; } }
      finally {
        entryButton.disabled = false;
        if (current() && openOffice?.entry === entry) {
          // 휴대폰에서는 단추가 닫힌 메뉴 안에 있어, 공간 안 첫 단추로 초점을 옮긴다.
          if (entryButton.getClientRects().length) entryButton.focus({ preventScroll: true });
          else entry.querySelector("button:not(.room-space-main-action)")?.focus({ preventScroll: true });
        }
      }
  }
  entry.append(entryButton);
  function closeWithEscape(event) {
    if (event.key === "Escape" && !event.defaultPrevented && !document.fullscreenElement &&
        !entry.classList.contains("studio-fill") && (entry.contains(event.target) || event.target === document.body)) {
      event.preventDefault();
      openOffice.close();
      entryButton.focus({ preventScroll: true });
    }
  }
  return { entry, mount };
}

function syncDynamicConversationUI(newMessages = []) {
  openOffice?.refresh();
  const msgContainer = document.getElementById("messages-scroll-box");
  const statusContainer = document.getElementById("chat-status-slot");
  const roomsContainer = document.getElementById("rooms-list-box");
  const membersContainer = document.getElementById("desktop-members-box");
  const guestHeading = document.getElementById("guest-room-heading");
  const roomSummary = document.getElementById("room-summary");
  const mainHeading = document.getElementById("owner-room-heading");

  if (statusContainer) renderStatusSlot(statusContainer);
  if (msgContainer && !state.dashboardOpen) renderMessagesTimeline(msgContainer, false, newMessages);
  renderChatPin();
  conversationTools?.refresh();
  if (roomsContainer) renderRoomListItems(roomsContainer);
  if (membersContainer) renderDesktopMembersList(membersContainer);
  const shortcuts = document.getElementById("assistant-shortcuts");
  if (shortcuts) renderAssistantShortcuts(shortcuts);
  if (roomSummary) renderRoomSummary(roomSummary);
  if (mainHeading && currentRoom()) mainHeading.textContent = currentRoom().name;
  composerPicker?.refresh();
  if (guestHeading) guestHeading.textContent = state.guestMeta.roomName || "초대받은 방";
  const menuRoomName = document.querySelector("#workspace-menu-panel .menu-room-name");
  if (menuRoomName && state.guestMeta.roomName) menuRoomName.textContent = state.guestMeta.roomName;
  if (state.guestMeta.roomName) {
    document.getElementById("guest-whats-new-slot")?.replaceWith(buildWhatsNewButton());
  }
}

// 방 글 안내 띠. 처음 들어왔을 때만 펼쳐 보이고, 접은 뒤에는 한 줄로 남아 언제든 다시 펼 수 있다. 문구는 없애지 않는다.
const TRUST_NOTICE_SEEN = "arsen-mailbox-trust-notice";
function buildTrustStrip(isolated) {
  let seen = false;
  try { seen = localStorage.getItem(TRUST_NOTICE_SEEN) === "seen"; } catch { /* 저장소를 못 쓰면 매번 펼쳐 보인다. */ }
  let expanded = !seen;
  const strip = el("div", { className: "trust-strip" }, isolated ? contextBadge() : null);
  const label = el("span", { className: "trust-strip-label", text: "방 글 안내" });
  const notice = el("span", { text: TRUST_NOTICE_SHORT });
  const toggle = el("button", { type: "button", className: "trust-strip-toggle",
    onClick: () => {
      expanded = !expanded;
      if (!expanded) {
        try { localStorage.setItem(TRUST_NOTICE_SEEN, "seen"); } catch { /* 이번 화면에서만 접힌다. */ }
      }
      sync();
    } });
  function sync() {
    notice.hidden = !expanded;
    label.hidden = expanded;
    strip.classList.toggle("is-collapsed", !expanded);
    toggle.textContent = expanded ? "안내 접기" : "안내 펼치기";
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.setAttribute("aria-label", expanded ? "방 글 안내 접기" : "방 글 안내 펼치기");
  }
  strip.append(label, notice, toggle);
  sync();
  return strip;
}

function roomTools(...actions) {
  const panel = el("div", { id: "room-tools", className: "room-tools", role: "group", "aria-label": "방 도구", hidden: true }, actions);
  const toggle = el("button", { type: "button", className: "btn room-tools-toggle",
    "aria-label": "방 도구", "aria-controls": panel.id, "aria-expanded": "false",
    onClick: () => {
      panel.hidden = !panel.hidden;
      if (!panel.hidden) {
        thread?.close();
        panel.querySelector("button").focus({ preventScroll: true });
      }
      toggle.setAttribute("aria-expanded", String(!panel.hidden));
    },
  }, "방 도구", icon("chevronDown", "icon-sm"));
  panel.prepend(el("header", {}, el("h2", { text: "방 도구" }),
    el("button", { type: "button", className: "btn btn-sm", text: "대화로",
      onClick: () => { toggle.click(); toggle.focus({ preventScroll: true }); } })));
  panel.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      panel.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      toggle.focus();
    }
  });
  return { toggle, panel };
}

function roomConversationButton(isGuest) {
  const session = state.sessionGen;
  // 글 삭제 뒤 roomGen이 바뀌어도 같은 방이면 검색 단추는 살아 있어야 한다.
  const roomId = isGuest ? state.guestRoomId : state.currentRoomId;
  conversationTools = buildConversationTools({
    isCurrent: () => session === state.sessionGen &&
      (isGuest ? state.guestRoomId : state.currentRoomId) === roomId,
    snapshot: () => ({
      messages: state.messages, now: nowSeconds(), retentionDays: state.retentionDays,
      floor: isGuest ? state.guestMeta.searchAfterId : 0,
      more: state.historyBefore !== null, loading: state.historyRequest, error: state.historyError,
    }),
    older: loadOlderMessages,
    jump: jumpToChatMessage,
  });
  const search = conversationTools.element.querySelector(".chat-search-trigger");
  search.className = "btn chat-search-trigger";
  search.append("대화 검색");
  return conversationTools.element;
}

function jumpToChatMessage(id) {
  document.querySelector('.room-tools-toggle[aria-expanded="true"]')?.click();
  const row = document.querySelector(`#messages-scroll-box [data-message-id="${id}"]`);
  row?.scrollIntoView({ block: "center", behavior: "instant" });
  row?.focus({ preventScroll: true });
}

function renderChatPin() {
  queueMicrotask(paintRoomCards);
  const slot = document.getElementById("chat-pin-slot");
  if (!slot) return;
  const pin = chatActions.pinned();
  const details = slot.firstElementChild;
  const ready = pin && state.messages.some((m) => m.id === pin.id);
  if (details?.dataset.messageId === String(pin?.id) && details.dataset.sender === pin.sender && details.dataset.preview === (pin.text || "")) {
    details.querySelector("button").disabled = !ready;
    return;
  }
  const next = buildPinnedBanner(pin, jumpToChatMessage, ready);
  if (next) { next.dataset.messageId = pin.id; next.dataset.sender = pin.sender; next.dataset.preview = pin.text || ""; }
  slot.replaceChildren(...(next ? [next] : []));
}

function renderRoomSummary(summary) {
  const roomId = state.route === "guest" ? state.guestRoomId : state.currentRoomId;
  const roster = state.participantsByRoom.get(roomId);
  const people = roster?.filter((p) => !p.revoked);
  const parts = [];
  if (state.route === "guest" && state.guestMeta.meName) {
    parts.push(`참가자: ${state.guestMeta.meName}`);
  }
  if (state.historyOpened) {
    const count = filterFreshMessages(state.messages, nowSeconds(), state.retentionDays).length;
    const partial = state.historyBefore !== null || state.historyCatchingUp;
    parts.push(`${partial ? "불러온 " : ""}글 ${count}개`);
  }
  if (people) {
    const ai = people.filter((p) => p.kind === "assistant").length;
    parts.push(`참가자 ${people.length}명${ai ? ` (AI ${ai}명)` : ""}`);
  }
  summary.textContent = parts.join(" · ");
}

// F30: 긴 방 이름이 제목 칸에서 두 줄이 되면 부제 줄을 접어 위쪽 줄 높이를 늘리지 않는다.
function syncLongRoomTitle() {
  const apply = () => {
    const title = document.querySelector(".title-stack > .pane-title");
    if (!title) return;
    title.closest(".title-stack")?.classList.toggle("is-long-title", title.scrollHeight > 30);
  };
  requestAnimationFrame(apply);
  if (!syncLongRoomTitle.listening) {
    syncLongRoomTitle.listening = true;
    window.addEventListener("resize", () => requestAnimationFrame(apply));
  }
}

function renderStatusSlot(slot) {
  clearNode(slot);
  const notice = lossNotice(state.lossState);
  if (notice) slot.appendChild(el("p", { className: "banner banner-warn", role: "status", text: notice }));
  if (!state.statusBanner) return;
  const cls =
    state.statusBanner.kind === "danger"
      ? "banner banner-danger"
      : state.statusBanner.kind === "accent"
        ? "banner banner-accent"
        : "banner banner-warn";
  slot.appendChild(
    el(
      "div",
      { className: cls, role: "status", "aria-live": "polite" },
      el("span", { text: state.statusBanner.text }),
      el(
        "button",
        {
          type: "button",
          className: "btn",
          // 방 목록부터 받지 못했으면 목록을 다시 받는다(열린 방이 없어 방 글 읽기는 할 일이 없다).
          onClick: () => (!state.currentRoomId && state.roomsFailure ? loadSpaceBootstrap() : pollCurrentRoom(false)),
        },
        icon("refresh", "icon-sm"),
        "다시 읽기",
      ),
    ),
  );
}

function roomPreviewText(room) {
  const caption = String(room.last_message ?? "").replace(/\s+/g, " ");
  if (room.last_message_image) return ("(이미지) " + caption).trimEnd();
  return caption || (room.preview_partial ? "방에서 대화를 확인하세요" : "아직 대화가 없어요");
}

function applySentRoomPreview(sent, caption, hasImage) {
  if (!Number.isSafeInteger(sent?.id) || sent.id < state.lastMessageId) return;
  const room = currentRoom();
  if (!room || sent.id < (room.lastPostedId ?? 0)) return;

  // An overview requested before this acknowledgement may contain the old preview.
  roomPreviewVersion++;
  room.lastPostedId = sent.id;
  room.last_message = caption;
  room.last_message_image = hasImage;
  room.last_message_at = nowSeconds();

  const card = document.querySelector('#rooms-list-box .room-card[aria-current="true"]');
  const preview = card?.querySelector(".room-card-preview");
  const meta = card?.querySelector(".room-card-meta");
  if (preview) preview.textContent = roomPreviewText(room);
  if (meta) {
    const time = meta.querySelector(".room-card-time");
    const text = formatTime(room.last_message_at);
    if (time) time.textContent = text;
    else meta.prepend(el("span", { className: "room-card-time", text }));
  }
}

// 처음 온 사람에게 공간을 열기 전 흐름을 네 줄로 보여 준다(첫 화면·열쇠 화면 공통).
const FIRST_STEPS = [
  ["공간 만들기", "초대 코드로 내 공간을 만들고, 받은 공간 열쇠를 안전한 곳에 저장합니다."],
  ["방 만들기", "일 하나에 방 하나를 만듭니다. 예: 블로그 글쓰기."],
  ["비서 넣기", "방의 ‘참가자 넣기’에서 비서를 고르고, 나온 연결 문구를 그 비서 앱에 붙여 넣습니다."],
  ["불러서 맡기기", "글에 @이름을 넣어 보내면 비서가 다음 확인 때 읽고 답합니다."],
];
function firstSteps() {
  return el("details", { className: "first-steps" },
    el("summary", {}, el("span", { className: "first-steps-title", text: "처음이라면" }), " ", el("span", { className: "first-steps-count", text: "4단계" })),
    el("ol", {}, ...FIRST_STEPS.map(([title, text]) =>
      el("li", {}, el("strong", { text: title }), el("span", { text })))),
    el("p", { className: "field-hint", text: "다른 기기에서는 저장해 둔 공간 열쇠로 같은 공간을 엽니다." }));
}

function renderRoomListItems(listBox) {
  const focused = listBox.contains(document.activeElement) ? document.activeElement.dataset : null;
  clearNode(listBox);
  if (!state.rooms.length) {
    listBox.appendChild(roomListEmpty(el, icon, {
      failure: state.roomsFailure,
      onCreate: (e) => triggerRoomCreate(roomSidebarTrigger(e.currentTarget)),
      onRetry: () => loadSpaceBootstrap(),
    }));
  }

  const workspace = state.ownerWorkspace;
  const lists = {};
  const unreadRooms = state.rooms.filter(r => !isRoomArchived(r.room_id) && (r.unread_count > 0 || r.unread_partial));
  const unreadNav = el("button", { type: "button", className: "room-group-toggle unread-nav",
    dataset: { roomGroup: "unread" }, "aria-pressed": String(Boolean(listBox.unreadOnly)),
    onClick: () => { listBox.unreadOnly = !listBox.unreadOnly; renderRoomListItems(listBox); } },
    icon("mail", "icon-sm"), `안 읽은 방 · ${unreadRooms.length}`);
  if (unreadRooms.length || listBox.unreadOnly) listBox.append(unreadNav);
  if (focused?.roomGroup === "unread") (unreadNav.isConnected ? unreadNav : listBox).focus({ preventScroll: true });
  const grouped = state.rooms.some(room => isRoomArchived(room.room_id));
  const groups = [
    ["open", "열린 방", listBox.unreadOnly ? unreadRooms : state.rooms.filter(room => !isRoomArchived(room.room_id)), listBox.unreadOnly ? "안 읽은 방이 없어요." : "열린 방이 없어요."],
    ["archive", "보관한 방", state.rooms.filter(room => isRoomArchived(room.room_id)), "보관한 방이 없어요."],
  ];
  for (const [key, label, rooms, empty] of groups) {
    if (listBox.unreadOnly && key === "archive") continue;
    const id = `room-group-${key}`;
    const body = el("div", { id, className: "room-group-body" });
    if (!grouped && key === "archive") continue;
    const open = !grouped || (workspace?.groups[key] ?? key === "open");
    const toggle = el("button", {
      type: "button", className: "room-group-toggle", dataset: { roomGroup: key },
      "aria-controls": id, "aria-expanded": String(open),
      onClick: () => {
        body.hidden = !body.hidden;
        toggle.setAttribute("aria-expanded", String(!body.hidden));
        if (workspace) {
          workspace.groups[key] = !body.hidden;
          saveOwnerLayout(workspace);
        }
      },
    }, icon("chevronDown", "icon-sm"), `${label} · ${rooms.length}`);
    body.hidden = !open;
    if (!rooms.length && state.rooms.length) body.append(el("p", { className: "field-hint room-group-empty", text: empty }));
    if (grouped) listBox.append(toggle);
    listBox.append(body);
    lists[key] = body;
    if (focused?.roomGroup === key) toggle.focus({ preventScroll: true });
  }
  for (const r of state.rooms) {
    if (listBox.unreadOnly && !unreadRooms.includes(r)) continue;
    const archived = isRoomArchived(r.room_id);
    const isCurrent = r.room_id === state.currentRoomId;
    const activeMembers = (state.participantsByRoom.get(r.room_id) || []).filter((p) => !p.revoked);
    const assistants = activeMembers.filter((p) => p.kind === "assistant");
    const invitedHumans = activeMembers.filter((p) => p.kind !== "assistant" && !p.is_owner);
    const nonOwners = [...assistants, ...invitedHumans];
    const avatarPool = nonOwners.length > 0 ? nonOwners : activeMembers;
    const shownAvatars = avatarPool.slice(0, 5);
    const extraCount = Math.max(0, avatarPool.length - 5);

    const avatarRow = el(
      "div",
      { className: "avatar-stack" },
      ...shownAvatars.map((p) => buildAvatar(p.name, kindMeta(p).id, "avatar-sm", profileWithAvatar(p))),
      extraCount > 0 ? el("span", { className: "avatar-more", text: `+${extraCount}` }) : null,
    );

    const unread = Number(r.unread_count) || 0;
    const card = el(
      "button",
      {
        type: "button",
        className: "room-card",
        dataset: { roomId: r.room_id },
        "aria-current": isCurrent ? "true" : "false",
        "aria-label": archived ? `${r.name} 다시 열기` : undefined,
        onClick: () => archived ? setRoomArchived(r.room_id, false) : selectRoom(r.room_id),
      },
      el(
        "div",
        { className: "room-card-top" },
        el("span", { className: "room-card-name", text: r.name }),
        el(
          "span",
          { className: "room-card-meta" },
          r.last_message_at
            ? el("span", { className: "room-card-time", text: formatTime(r.last_message_at) })
            : null,
          unread > 0 || r.unread_partial ? el("span", {
            className: "unread-badge",
            text: unread >= 100 ? "99+" : r.unread_partial ? "…" : String(unread),
            "aria-label": unread >= 100 ? "읽지 않은 글 100개 이상" : r.unread_partial
              ? (unread ? `읽지 않은 글 최소 ${unread}개` : "읽지 않은 글 확인이 필요합니다")
              : `읽지 않은 글 ${unread}개`,
          }) : null,
        ),
      ),
      el("span", {
        className: "room-card-preview",
        text: roomPreviewText(r),
      }),
      archived ? el("span", { className: "room-restore-label", text: "다시 열기" }) : avatarRow,
    );
    lists[archived ? "archive" : "open"].appendChild(card);
    if (focused?.roomId === r.room_id) card.focus({ preventScroll: true });
  }
}

function replyInComposer(message, focus = true, thread = false) {
  state.replyTo = { id: message.id, sender: message.sender, ...(thread ? { thread: true } : {}) };
  syncReplyBar();
  if (focus) document.getElementById("composer-textarea")?.focus();
}

// 스레드 패널과 입력창 연결: 열려 있는 동안 입력창은 그 스레드에 답하고, 닫히면 답장 대상을 푼다.
const threadReply = (message, focus) => replyInComposer(message, focus, true);
function endThreadReply() {
  if (!state.replyTo?.thread) return;
  state.replyTo = null;
  syncReplyBar();
}

// 답장 인용 줄: 불러온 글에 원글이 있으면 보낸 사람과 첫 줄을, 없으면 글 번호를 보인다.
function replyReference(id, messages, members) {
  const origin = messages.find(x => x.id === id);
  if (!origin) return el("div", { className: "msg-reply-ref", text: `#${id} 글에 답장` });
  const sender = members.find(p => p.participant_id === (origin.relayed_for || origin.participant_id))?.name ?? origin.sender;
  const line = (origin.text || (origin.image ? "이미지" : "")).split("\n", 1)[0];
  return el("div", { className: "msg-reply-ref", title: `#${id} 글에 답장` },
    el("strong", { text: sender }), line ? el("span", { text: Array.from(line).slice(0, 60).join("") }) : null);
}

function renderMessagesTimeline(scrollBox, prepended = false, newMessages = []) {
  imageViewer.resetViewport();
  const oldTop = scrollBox.scrollTop;
  const oldHeight = scrollBox.scrollHeight;
  const wasNearBottom = oldHeight - oldTop - scrollBox.clientHeight < 64;
  const restoreHistoryFocus = scrollBox.contains(document.activeElement) && document.activeElement?.dataset.historyMore === "true";
  const focusedImage = scrollBox.contains(document.activeElement) ? document.activeElement.dataset.imageId : null;
  const focusedAction = scrollBox.contains(document.activeElement) ? document.activeElement.dataset.messageAction : null;
  clearNode(scrollBox);

  const isGuest = state.route === "guest";
  const room = isGuest ? { room_id: state.guestRoomId, name: state.guestMeta.roomName } : currentRoom();

  if (!room) {
    scrollBox.appendChild(
      el(
        "div",
        { className: "empty-state" },
        el("p", { className: !state.rooms.length && state.roomsFailure ? "keep-words" : undefined,
          text: !state.rooms.length && state.roomsFailure
          ? "방 목록을 불러오면 여기에서 대화를 이어갈 수 있어요."
          : state.rooms.some(r => isRoomArchived(r.room_id))
          ? "열린 방이 없어요. 보관한 방에서 대화를 이어갈 수 있어요."
          : "방을 선택하거나 새 방을 만들어 대화를 시작하세요." }),
        state.rooms.some(r => isRoomArchived(r.room_id)) ? el("button", {
          type: "button", className: "btn", id: "show-archived-rooms", text: "보관한 방 보기",
          onClick: () => {
            const workspace = state.ownerWorkspace;
            if (!workspace) return;
            workspace.groups.archive = true;
            saveOwnerLayout(workspace);
            const list = document.getElementById("rooms-list-box");
            if (list) renderRoomListItems(list);
            if (compactRoomLayout.matches) document.getElementById("rooms-drawer-toggle")?.click();
            else if (!workspace.roomListOpen) document.getElementById("room-list-fold-toggle")?.click();
            list?.querySelector('[data-room-group="archive"]')?.focus({ preventScroll: true });
          },
        }) : null,
        state.ownerKeyVerified && !state.rooms.length && !state.roomsFailure ? el("button", {
          type: "button", className: "btn btn-primary mobile-only",
          onClick: (e) => triggerRoomCreate(e.currentTarget),
        }, icon("plus", "icon-sm"), "새 방") : null,
      ),
    );
    return;
  }

  let historyButton;
  if (state.historyBefore !== null) {
    historyButton = el("button", {
      type: "button",
      className: "btn btn-sm",
      "data-history-more": "true",
      "aria-disabled": String(Boolean(state.historyRequest)),
      text: state.historyRequest ? "이전 글 불러오는 중…" : "이전 글 더 보기",
      onClick: () => void loadOlderMessages(),
    });
    if (state.historyRequest && window.EunhoFX) {
      const orb = window.EunhoFX.orbEl("searching", 20, { label: "이전 글 불러오는 중" });
      orb.classList.add("fx-inline-orb");
      historyButton.prepend(orb);
    }
    scrollBox.appendChild(el("div", { className: "action-row" }, historyButton,
      state.historyError ? el("p", { className: "field-hint", role: "status", text: state.historyError }) : null));
  }
  if (restoreHistoryFocus) (historyButton ?? scrollBox).focus({ preventScroll: true });

  // 렌더링 직전에도 항상 30일 만료 필터 강제 적용
  const fresh = filterFreshMessages(state.messages, nowSeconds(), state.retentionDays);
  const threads = threadIndex(fresh, state.questions);
  thread?.update(threads);
  if (!fresh.length && !state.historyOpened && state.statusBanner) {
    // 글을 받지 못했을 때(한도·오류)는 '아직 글이 없어요'와 참가자 넣기를 띄우지 않는다. 이유는 위 안내 띠에 있다.
    scrollBox.appendChild(el("div", { className: "empty-state" },
      el("p", { className: "keep-words", text: "글을 불러오면 여기에 보여요." })));
    return;
  }
  if (!fresh.length) {
    scrollBox.appendChild(
      el(
        "div",
        { className: "empty-state" },
        !isGuest && state.welcomeRoomId === room.room_id
          ? el("p", {
              className: "welcome-room-note keep-words",
              text: "방이 만들어졌어요. 아래 입력칸에 첫 글을 쓰거나, 전체 메뉴의 안내에서 사용법을 볼 수 있어요.",
            })
          : null,
        el("p", { text: isGuest ? "아직 글이 없어요. 첫 글을 남겨 보세요." :
          "아직 글이 없어요. 비서를 넣었다면 글에 @이름을 넣어 불러 보세요. 비서는 다음 확인 때 읽고 답합니다." }),
        !isGuest
          ? el(
              "button",
              {
                type: "button",
                className: "btn btn-primary",
                onClick: (e) => triggerAddParticipant(e.currentTarget),
              },
              icon("plus", "icon-sm"),
              "참가자 넣기",
            )
          : null,
      ),
    );
    return;
  }

  const generation = state.sessionGen;
  const view = state.roomGen;
  const isCurrent = () => generation === state.sessionGen && view === state.roomGen;
  const auth = isGuest ? { participantKey: getRoomKey(room.room_id) } : { spaceKey: getSpaceKey() };
  const roomPath = `/api/rooms/${encodeURIComponent(room.room_id)}`;
  const members = currentParticipants();
  const ownerSeat = members.find((p) => p.is_owner);
  let prevDateKey = "";
  let previous;

  for (const m of fresh) {
    const dk = dateKeyOf(m.created_at);
    const newDay = Boolean(dk && dk !== prevDateKey);
    if (newDay) {
      prevDateKey = dk;
      scrollBox.appendChild(
        el("div", { className: "date-divider", text: formatDateLabel(m.created_at) }),
      );
    }

    // 서버가 붙인 대신 올림 표시만 신뢰 (본문 텍스트 접두사로 위조 불가)
    const serverRelayed = Boolean(m.relay_label);

    const isMine = !serverRelayed && (
      isGuest
        ? (state.guestMeta.meId && m.participant_id === state.guestMeta.meId) ||
          (!m.participant_id && state.guestMeta.meName && m.sender === state.guestMeta.meName)
        : ownerSeat && m.participant_id === ownerSeat.participant_id
    );

    const matchedMember = members.find((p) => p.participant_id === (m.relayed_for || m.participant_id));
    const displaySender = matchedMember?.name ?? m.sender;
    const kMeta = kindMeta(
      matchedMember || {
        kind: m.sender_kind || "other",
        ai_type: m.ai_type || (m.sender_kind === "human" ? "human" : "other"),
      },
    );

    const [bodyNode, moreBtn] = buildFoldedMessage(m, state.expandedMsgIds.has(m.id), () => {
      if (state.expandedMsgIds.has(m.id)) state.expandedMsgIds.delete(m.id);
      else state.expandedMsgIds.add(m.id);
      renderMessagesTimeline(scrollBox);
    });
    bodyNode?.querySelectorAll(".chat-document-card").forEach((link, i) => {
      link.dataset.messageAction = `document-${m.id}-${i}`;
    });
    const reply = () => replyInComposer(m);

    const replyBtn = el(
      "button",
      {
        type: "button",
        className: "msg-reply-btn",
        dataset: { messageAction: `reply-${m.id}` },
        "aria-label": `${displaySender}의 글에 답장`,
        title: "답장",
        onClick: reply,
      },
      icon("reply", "icon-sm"),
    );
    const canDelete = !isGuest || (state.guestMeta.kind === "human" && state.guestMeta.meId && state.guestMeta.meId === m.participant_id);
    const remove = canDelete ? async () => {
      if (!isCurrent() || !window.confirm(`글 #${m.id}과 첨부 이미지를 모두의 대화에서 삭제할까요? 답글 본문은 남습니다.`)) return;
      try {
        await apiRequest(`${roomPath}/messages/${m.id}`, {
          ...auth, method: "DELETE", body: { confirm: "글 삭제" },
        });
        if (isCurrent()) {
          invalidateDeletedHistory();
          await pollCurrentRoom(true, true);
        }
      } catch (err) {
        if (!isCurrent()) return;
        if (isAuthRefusal(err)) handleDefinitiveAuthRefusal(err, isGuest);
        else window.alert(errorMessage(err));
      }
    } : null;
    const deleteBtn = remove ? el("button", {
      type: "button", className: "msg-reply-btn msg-delete-btn", title: "글 삭제", "aria-label": `글 #${m.id} 삭제`,
      dataset: { messageAction: `delete-${m.id}` }, onClick: remove,
    }, icon("trash", "icon-sm")) : null;
    const actionCurrent = () => isCurrent() && state.messages.some((x) => x.id === m.id) &&
      filterFreshMessages([m], nowSeconds(), state.retentionDays).length > 0;
    const openThread = () => {
      document.querySelector('.room-tools-toggle[aria-expanded="true"]')?.click();
      thread?.open(m.id, threads);
    };
    const openMenu = () => chatActions.open({
      message: m, isCurrent: actionCurrent, reply, remove, thread: openThread,
      restore: () => document.querySelector(`[data-message-action="menu-${m.id}"]`)?.focus({ preventScroll: true }),
      onError: (err) => {
        if (isCurrent() && isAuthRefusal(err)) handleDefinitiveAuthRefusal(err, isGuest);
        return errorMessage(err);
      },
      react: !isGuest || state.guestMeta.kind === "human" ? async (reaction, enabled) => {
        const result = await apiRequest(`${roomPath}/messages/${m.id}/reactions`, {
          ...auth, method: "POST", body: { reaction, enabled },
        });
        if (!actionCurrent()) return;
        chatActionRevision += 1;
        chatActions.setReactions(result);
        renderMessagesTimeline(scrollBox);
      } : null,
      pinMessage: isGuest ? null : async (id) => {
        await apiRequest(`${roomPath}/pin`, { ...auth, method: "PATCH", body: { message_id: id } });
        if (!actionCurrent()) return;
        chatActionRevision += 1;
        chatActions.setPin(id === null ? null : { ...m, sender: displaySender, text: Array.from(m.text).slice(0, 500).join("") });
        renderChatPin();
      },
    });
    // 이름과 같은 종류 칩("부이 [부이]")은 중복이라 생략한다.
    const sameLabel = kMeta.label.replace(/\s+/g, "").toLowerCase() === String(displaySender).replace(/\s+/g, "").toLowerCase();

    const bubble = el(
      "div",
      { className: "msg-bubble" },
      m.reply_to ? replyReference(m.reply_to, fresh, members) : null,
      m.image ? imageViewer.render(m, {
        path: `/api/rooms/${encodeURIComponent(room.room_id)}/image/${m.id}`,
        auth,
        isCurrent,
        onError: (err) => { if (isCurrent() && isAuthRefusal(err)) handleDefinitiveAuthRefusal(err, isGuest); },
        onDelete: isGuest ? null : async () => {
          if (!isCurrent()) return;
          try {
            await apiRequest(`/api/rooms/${encodeURIComponent(room.room_id)}/image/${m.id}`, { ...auth, method: "DELETE" });
          } catch (err) {
            if (isCurrent() && isAuthRefusal(err)) handleDefinitiveAuthRefusal(err, false);
            throw err;
          }
          if (!isCurrent()) return;
          imageViewer.forget(m.id);
          delete m.image;
          renderMessagesTimeline(scrollBox);
          await pollCurrentRoom(true, true);
        },
      }) : null,
      m.text ? bodyNode : null,
      buildQuestionStatus(m),
      buildReactionChips(chatActions.items(m.id)),
    );

    const root = threads.roots.get(m.id);
    const replyCount = root === m.id ? threads.groups.get(root).length - 1 : 0;
    const threadButton = el("button", { type: "button", className: "thread-trigger",
      dataset: { messageAction: `thread-${m.id}` }, "aria-label": `글 #${m.id} 스레드 열기`,
      onClick: openThread }, replyCount ? `답글 ${replyCount}개` : "스레드");
    const grouped = !newDay && previous?.participant_id && previous.participant_id === m.participant_id &&
      previous.relayed_for === m.relayed_for && previous.relay_label === m.relay_label &&
      previous.sender === m.sender && m.created_at - previous.created_at <= 300;
    previous = m;
    const metaRow = el(
          "div",
          { className: "msg-meta" },
          el("span", {
            className: "sender-name",
            dataset: { kind: kMeta.id },
            title: displaySender,
            text: displaySender,
          }),
          matchedMember?.is_owner && displaySender === "공간 주인" ? null
            : el("span", { className: "chip",
              title: m.sender_kind === "assistant" || matchedMember?.kind === "assistant" ? kMeta.label : undefined,
              text: matchedMember?.is_owner ? "방장"
              : m.sender_kind === "assistant" || matchedMember?.kind === "assistant"
                ? "AI" : "사람" }),
          serverRelayed
            ? el("span", { className: "chip chip-relay", text: "사용자가 대신 올림" })
            : null,
          el("time", { text: formatTime(m.created_at) }),
          participantNotes(matchedMember),
          el("span", { className: "msg-actions" },
            el("span", { className: "chat-message-number", text: `#${m.id}` }),
            replyCount ? null : threadButton, deleteBtn,
            el("button", { type: "button", className: "chat-message-menu", "aria-label": `글 #${m.id} 메뉴`,
              "aria-haspopup": "dialog", dataset: { messageAction: `menu-${m.id}` }, onClick: openMenu }, "⋯")),
        );

    // 터치에서는 말풍선을 눌러 답장 버튼을 연다(링크·버튼을 누른 경우는 제외).
    bubble.addEventListener("click", (e) => {
      if (!window.matchMedia("(pointer: coarse)").matches || e.target.closest("a,button")) return;
      const showActions = state.actionMsgId !== m.id;
      scrollBox.querySelector(".msg-row.show-actions")?.classList.remove("show-actions");
      state.actionMsgId = showActions ? m.id : null;
      row.classList.toggle("show-actions", showActions);
    });
    bindMessageMenu(bubble, openMenu);

    const row = el(
      "article",
      { className: `msg-row${grouped ? " is-grouped" : ""}${isMine ? " is-mine" : ""}${state.actionMsgId === m.id ? " show-actions" : ""}`,
        tabindex: "-1", dataset: { messageId: m.id } },
      buildAvatar(displaySender, kMeta.id, isMine ? "workspace-own-avatar message-own-avatar" : "", profileWithAvatar(matchedMember)),
      el(
        "div",
        { className: "msg-col" },
        metaRow,
        el("div", { className: "msg-bubble-row" }, bubble, replyBtn),
        moreBtn ? el("div", { className: "msg-footer-actions" }, moreBtn) : null,
        replyCount ? el("div", { className: "msg-thread-row" }, threadButton) : null,
      ),
    );

    scrollBox.appendChild(row);
    if (newMessages.includes(m)) window.EunhoFX?.develop(bubble, 700);
  }

  if (!isGuest && restoreOwnerRoomView(scrollBox)) { /* saved anchor applied */ }
  else if (prepended) scrollBox.scrollTop = oldTop + scrollBox.scrollHeight - oldHeight;
  else scrollBox.scrollTop = wasNearBottom ? scrollBox.scrollHeight : oldTop;
  imageViewer.restoreFocus(focusedImage, scrollBox);
  if (focusedAction) {
    (scrollBox.querySelector(`[data-message-action="${CSS.escape(focusedAction)}"]`) ?? scrollBox).focus({ preventScroll: true });
  }
}

function buildQuestionStatus(message) {
  const targets = [...(state.questions.get(message.id)?.values() ?? [])]
    .sort((a, b) => (a.step ?? 0) - (b.step ?? 0));
  if (!targets.length) return null;
  const chips = el("div", { className: "question-chips", "aria-label": "질문별 답변 상태" });
  for (const target of targets) {
    const participant = currentParticipants().find((p) => p.participant_id === target.participant_id);
    const { done, text } = questionBadge(target, participant, nowSeconds());
    const label = `${target.step ? `${target.step}. ` : ""}${target.participant_name}`;
    chips.append(el("span", { className: done ? "chip chip-connected" : "chip", text: `${label} · ${text}` }));
  }
  return chips;
}

const memberNames = new Intl.Collator("ko", { numeric: true });
function byMemberName(a, b) {
  return memberNames.compare(a.name, b.name) || a.participant_id.localeCompare(b.participant_id);
}
const statusOptions = [
  ["connected", "최근 5분 확인"], ["last_seen", "이전 확인"], ["created", "첫 확인 전"],
  ["paused", "꺼짐"], ["revoked", "폐기됨"], ["unsupported", "자동 연결 미지원"], ["unknown", "기록 미확인"],
];
function assistantStatus(p) {
  if (p.kind !== "assistant" || p.is_owner) return "";
  if (p.revoked) return "revoked";
  if (assistantPaused(p)) return "paused";
  if (kindMeta(p).manualRelayOnly) return "unsupported";
  return statusOptions.some(([key]) => key === p.status) ? p.status : "unknown";
}

function renderDesktopMembersList(box) {
  const focusedMember = box.contains(document.activeElement) ? document.activeElement.dataset.memberId : null;
  clearNode(box);
  const room = currentRoom();
  if (!room) {
    box.appendChild(el("p", { className: "field-hint", text: "방을 선택하면 참가자 목록이 표시됩니다." }));
    return;
  }
  box.classList.toggle("compact-members", state.compactMembers);
  const rank = p => {
    const i = statusOptions.findIndex(([key]) => key === assistantStatus(p));
    return i < 0 ? statusOptions.length : i;
  };
  const members = currentParticipants().filter(p =>
    (state.memberFilter === "all" || participantRole(p) === state.memberFilter) &&
    (state.statusFilter === "all" || assistantStatus(p) === state.statusFilter)
  ).sort((a, b) => (state.sortByStatus && rank(a) - rank(b)) || byMemberName(a, b));
  if (!members.length) box.append(el("p", { className: "field-hint", text: "표시할 참가자가 없습니다." }));
  for (const p of members) {
    const meta = kindMeta(p);
    const st = serverParticipantStatus(p);
    const isAssistant = p.kind === "assistant" && !p.is_owner && !p.revoked && !assistantPaused(p);
    const statusText = p.statusLabel ?? st.chipText;
    const description = p.displayName + " · " + statusText;
    const row = el(
        "button",
        {
          type: "button",
          className: "member-row",
          dataset: { memberId: p.participant_id },
          title: description, "aria-label": description,
          onClick: (e) => triggerParticipantDetail(p, roomSidebarTrigger(e.currentTarget)),
        },
        buildAvatar(p.name, meta.id, "", profileWithAvatar(p)),
        el(
          "div",
          { className: "member-row-info" },
          el(
            "div",
            { className: "member-row-title" },
            p.nameSuffix
              ? el("span", { className: "numbered-name", title: p.displayName },
                  el("span", { text: p.name }), el("span", { text: p.nameSuffix }))
              : el("span", { title: p.name, text: p.name }),
            el("span", { className: st.chipClass, text: statusText }),
          ),
          el("span", {
            className: "member-row-sub",
            // 역할과 종류가 같은 말이면(사람 · 사람) 한 번만 쓴다.
            text: meta.label === participantRoleLabel(p) || meta.label.replace(/\s+/g, "") === p.name.replace(/\s+/g, "")
              ? participantRoleLabel(p)
              : `${participantRoleLabel(p)} · ${meta.label}`,
          }),
          participantNotes(p),
          isAssistant ? buildLiveScheduleNode(p, "inline", "member-schedule-line", "span") : null,
        ),
      );
    if (openOffice?.toggle && p.kind === "assistant" && !p.revoked && !p.is_owner) {
      const enabled = !assistantPaused(p);
      const access = el("button", { type:"button", className:"btn btn-sm", role:"switch",
        "aria-label": p.displayName + " 비서 접근", "aria-checked": String(enabled),
        onClick: async () => {
          access.disabled = true;
          try { await openOffice?.toggle(p.participant_id, !enabled); }
          finally { access.disabled = false; }
        },
      }, enabled ? "ON" : "OFF");
      box.append(el("div", { className:"office-member-row" }, row, access));
    } else box.append(row);
  }
  if (focusedMember) box.querySelector(`[data-member-id="${CSS.escape(focusedMember)}"]`)?.focus({ preventScroll: true });
}

function syncReplyBar() {
  thread?.syncReplying?.(Boolean(state.replyTo?.thread));
  const bar = document.getElementById("composer-reply-bar");
  if (!bar) return;
  if (!state.replyTo) {
    bar.hidden = true;
    clearNode(bar);
    return;
  }
  bar.hidden = false;
  bar.replaceChildren(
    el("span", { text: state.replyTo.thread ? `스레드에 답장 중 · ${state.replyTo.sender}` : `${state.replyTo.sender}에게 답장 중` }),
    el(
      "button",
      {
        type: "button",
        className: "mini-action-btn",
        onClick: () => {
          state.replyTo = null;
          syncReplyBar();
        },
      },
      "취소",
    ),
  );
}

/* =========================================================================
   시트 열기 액션 핸들러 (/app)
   ========================================================================= */
function triggerRoomCreate(trigger) {
  const generation = state.sessionGen;
  let firstRoom = false;
  const spaceKey = getSpaceKey();
  openRoomCreateSheet(sheets, {
    trigger,
    onOpenGift: () => triggerRoomGift(trigger),
    onLoadOptions: () => apiRequest("/api/me/room-templates", { spaceKey }),
    onCreateRoom: async (name, options) => {
      if (generation !== state.sessionGen) return;
      firstRoom = state.ownerKeyVerified && state.rooms.length === 0;
      const res = await apiRequest("/api/rooms", { method: "POST", spaceKey, body: { name, ...options } });
      if (generation === state.sessionGen) return res;
    },
    onOpenRoom: async id => {
      if (generation !== state.sessionGen) return;
      await loadSpaceBootstrap();
      if (generation !== state.sessionGen || !id) return;
      await selectRoom(id);
      if (firstRoom && state.rooms.length === 1 && generation === state.sessionGen &&
          state.route === "app" && state.currentRoomId === id && !state.settingsOpen && !state.dashboardOpen) {
        state.welcomeRoomId = id;
        renderApp();
      }
    },
  });
}

function roomGiftRequest(generation, spaceKey, path, method, body) {
  if (generation !== state.sessionGen || state.route !== "app" || getSpaceKey() !== spaceKey)
    return Promise.reject(new Error("공간을 다시 확인해 주세요."));
  return apiRequest(path, { spaceKey, method, body });
}

function triggerRoomGift(trigger) {
  const generation = state.sessionGen;
  const spaceKey = getSpaceKey();
  const gift = "/api/me/room-gifts";
  const request = (path, method, body) => roomGiftRequest(generation, spaceKey, path, method, body);
  openRoomGiftOutbox(sheets, {
    trigger,
    loadTemplates: () => request("/api/me/room-templates", "GET"),
    list: () => request(gift, "GET"),
    create: body => request(gift, "POST", body),
    cancel: id => request(gift + "/" + encodeURIComponent(id), "DELETE"),
  });
}

function showIncomingGift(token, generation, spaceKey) {
  const request = (action, body) => roomGiftRequest(generation, spaceKey, "/api/room-gifts/" + action, "POST", { token, ...body });
  openIncomingRoomGift(sheets, {
    spaceName: state.meInfo?.nickname,
    preview: () => request("preview"),
    accept: () => request("accept", { confirm: true }),
    openRoom: async id => {
      if (generation !== state.sessionGen || getSpaceKey() !== spaceKey || state.route !== "app") return;
      await loadSpaceBootstrap();
      if (generation === state.sessionGen && getSpaceKey() === spaceKey) await selectRoom(id);
    },
  });
}

function writeConnectionProbe(pid) {
  openOffice?.close();
  const composer = document.getElementById("composer-textarea");
  if (!composer) return;
  if (!composer.value.trim()) {
    composer.value = `@{${pid}} 연결을 확인해 주세요. (${new Date().toLocaleTimeString("ko-KR")})`;
    composer.dispatchEvent(new Event("input", { bubbles: true }));
  }
  composer.focus();
}

function checkAssistantConnection(roomId, pid, spaceKey) {
  return apiRequest(`/api/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(pid)}/connection`, { spaceKey });
}

function triggerAddParticipant(trigger, initialKind = null) {
  const room = currentRoom();
  if (!room) return;
  const generation = state.sessionGen;
  const view = state.roomGen;
  const spaceKey = getSpaceKey();
  const valid = () => generation === state.sessionGen && view === state.roomGen && spaceKey === getSpaceKey();
  if (!initialKind) return openRoomInvites(sheets, {
    trigger, roomName: room.name, roomId: room.room_id, spaceKey, valid,
    onAdd: (kind) => { if (valid()) triggerAddParticipant(trigger, kind); },
  });
  openAddParticipantSheet(sheets, {
    roomName: room.name,
    trigger,
    initialKind,
    participantsByRoom: state.participantsByRoom,
    messages: state.messages,
    assistantDefaults: state.meInfo?.assistant_defaults ?? {},
    onLoadConnections: () => apiRequest("/api/me/assistant-connections", { spaceKey }),
    assistantApi: {
      load: () => apiRequest("/api/me/ai", { spaceKey }),
      mount: (box) => mountAssistantApi(box, {
        roomId: room.room_id, roomName: room.name,
        request: (path, method = "GET", body) => {
          if (!valid()) throw new Error("방을 다시 열어 주세요.");
          return apiRequest(path, { spaceKey, method, body });
        },
      }),
    },
    onRememberDefault: async (payload) => {
      if (!valid()) throw new Error("room changed");
      const value = await apiRequest("/api/me/assistant-defaults", { method: "PATCH", spaceKey, body: payload });
      if (valid()) {
        state.meInfo ??= {};
        state.meInfo.assistant_defaults ??= {};
        state.meInfo.assistant_defaults[value.ai_type] = value;
      }
      return value;
    },
    onSubmitParticipant: async (payload) => {
      if (!valid()) throw new Error("room changed");
      return apiRequest(`/api/rooms/${encodeURIComponent(room.room_id)}/participants`, {
        method: "POST",
        spaceKey,
        body: payload,
      });
    },
    onCheckConnection: (pid) => {
      if (!valid()) throw new Error("방을 다시 열어 주세요.");
      return checkAssistantConnection(room.room_id, pid, spaceKey);
    },
    onWriteProbe: (pid) => { if (valid()) writeConnectionProbe(pid); },
    onAfterChange: () => {
      if (generation === state.sessionGen) return pollCurrentRoom(false, true);
    },
  });
}

function triggerParticipantDetail(participant, trigger) {
  const room = currentRoom();
  if (!room) return;
  const generation = state.sessionGen;
  const view = state.roomGen;
  const valid = () => generation === state.sessionGen && view === state.roomGen;
  openParticipantDetailSheet(sheets, {
    participant: profileWithAvatar(participant),
    roomName: room.name,
    trigger,
    onCheckConnection: (pid) => {
      if (!valid()) throw new Error("방을 다시 열어 주세요.");
      return checkAssistantConnection(room.room_id, pid, getSpaceKey());
    },
    onWriteProbe: (pid) => { if (valid()) writeConnectionProbe(pid); },
    onUpdateParticipant: async (pid, patchBody) => {
      if (generation !== state.sessionGen || view !== state.roomGen) throw new Error("참가자 화면을 다시 열어 주세요.");
      const spaceKey = getSpaceKey();
      return apiRequest(
        `/api/rooms/${encodeURIComponent(room.room_id)}/participants/${encodeURIComponent(pid)}`,
        {
          method: "PATCH",
          spaceKey,
          body: patchBody,
        },
      );
    },
    onReissue: async (pid, delivery) => {
      bumpRoomGen();
      const spaceKey = getSpaceKey();
      return apiRequest(
        `/api/rooms/${encodeURIComponent(room.room_id)}/participants/${encodeURIComponent(pid)}/reissue`,
        {
          method: "POST",
          spaceKey,
          body: { delivery },
        },
      );
    },
    onByokUpdate: (pid, body) => {
      if (generation !== state.sessionGen || view !== state.roomGen) throw new Error("room changed");
      return apiRequest(`/api/rooms/${encodeURIComponent(room.room_id)}/participants/${encodeURIComponent(pid)}/byok`,
        { method: "PATCH", spaceKey: getSpaceKey(), body });
    },
    onByokDisconnect: (pid) => {
      if (generation !== state.sessionGen || view !== state.roomGen) throw new Error("room changed");
      return apiRequest(`/api/rooms/${encodeURIComponent(room.room_id)}/participants/${encodeURIComponent(pid)}/byok`,
        { method: "DELETE", spaceKey: getSpaceKey() });
    },
    onRevoke: async (pid) => {
      bumpRoomGen();
      const spaceKey = getSpaceKey();
      return apiRequest(
        `/api/rooms/${encodeURIComponent(room.room_id)}/participants/${encodeURIComponent(pid)}/revoke`,
        {
          method: "POST",
          spaceKey,
          body: {},
        },
      );
    },
    onAfterChange: () => {
      if (generation === state.sessionGen) return pollCurrentRoom(false, true);
    },
  });
}

async function exportCurrentRoom(format, roomId, isGuest, valid) {
  const args = isGuest ? { participantKey: getRoomKey(roomId) } : { spaceKey: getSpaceKey() };
  const chunks = [];
  let since = 0, until = null, policy = null;
  for (;;) {
    if (!valid()) throw new Error("room changed");
    const query = new URLSearchParams({ format, since });
    if (until !== null) {
      query.set("until", until);
      query.set("policy", policy);
    }
    const path = `/api/rooms/${encodeURIComponent(roomId)}/export?${query}`;
    let result;
    try {
      result = await apiRequest(path, args);
    } catch (err) {
      const retry = err.retryAfter || 60;
      if (err.status !== 429 || retry > 60) throw err;
      await new Promise((resolve) => setTimeout(resolve, retry * 1000));
      if (!valid()) throw new Error("room changed");
      result = await apiRequest(path, args);
    }
    if (!valid()) throw new Error("room changed");
    if (result.chunk) chunks.push(result.chunk);
    if (!result.more) break;
    if (result.next <= since) throw new Error("export cursor did not advance");
    since = result.next;
    until = result.until;
    policy = result.policy;
  }
  const mime = { md: "text/markdown", txt: "text/plain", csv: "text/csv", json: "application/json" }[format];
  const parts = format === "json" ? ["[\n", ...chunks.flatMap((c, i) => i ? [",\n", c] : [c]), "\n]\n"] : chunks;
  downloadTextFile(`arsen-mailbox-${roomId}.${format}`, new Blob(parts, { type: mime + ";charset=utf-8" }));
}

function hasLoadedSpacePolicy(me) {
  return Boolean(
    me &&
      typeof me.room_limit === "number" &&
      typeof me.participant_limit === "number" &&
      (me.retention_days === null || typeof me.retention_days === "number"),
  );
}

async function copyToClipboard(text) {
  if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
    throw new Error("clipboard_unavailable");
  }
  await navigator.clipboard.writeText(text);
}

function selectElementText(node) {
  if (!node) return;
  if (typeof node.focus === "function") node.focus({ preventScroll: true });
  if (typeof node.select === "function") {
    node.select();
    return;
  }
  const selection = window.getSelection?.();
  if (!selection || typeof document.createRange !== "function") return;
  const range = document.createRange();
  range.selectNodeContents(node);
  selection.removeAllRanges();
  selection.addRange(range);
}

async function openSpaceSettings(trigger) {
  const generation = state.sessionGen;
  const view = state.roomGen;
  const current = () => generation === state.sessionGen && view === state.roomGen &&
    state.route === "app";
  if (!current()) return;
  if (trigger) trigger.disabled = true;
  try {
    const overview = await apiRequest("/api/me", { spaceKey: getSpaceKey() });
    if (current()) {
      state.meInfo = overview;
      state.lossState = overview.loss_state;
      state.meLoadError = "";
      if (Object.hasOwn(overview, "retention_days")) {
        state.retentionDays = overview.retention_days;
        state.retentionRevision = overview.retention_revision;
      }
    }
  } catch (err) {
    if (!current()) return;
    if (isAuthRefusal(err)) {
      handleDefinitiveAuthRefusal(err, false);
      return;
    }
    state.meInfo = null;
    state.lossState = null;
    state.meLoadError = errorMessage(err);
  } finally {
    if (trigger) trigger.disabled = false;
  }
  if (!current()) return;
  stopTimers();
  captureOwnerRoomView();
  state.settingsOpen = true;
  state.dashboardOpen = false;
  renderApp();
}

let settingsRetrySeq = 0;

async function reloadSpaceSettings(trigger, onRefresh, onBusy) {
  const seq = ++settingsRetrySeq;
  const generation = state.sessionGen;
  const current = () => generation === state.sessionGen && state.route === "app" && state.settingsOpen;
  if (!current()) return;
  onBusy?.(true);
  if (trigger) trigger.disabled = true;
  try {
    const overview = await apiRequest("/api/me", { spaceKey: getSpaceKey() });
    if (!current() || seq !== settingsRetrySeq) return;
    state.meInfo = overview;
    state.lossState = overview.loss_state;
    state.meLoadError = "";
    if (Object.hasOwn(overview, "retention_days")) {
      state.retentionDays = overview.retention_days;
      state.retentionRevision = overview.retention_revision;
    }
    onRefresh?.();
  } catch (err) {
    if (!current() || seq !== settingsRetrySeq) return;
    if (isAuthRefusal(err)) {
      handleDefinitiveAuthRefusal(err, false);
      return;
    }
    state.meInfo = null;
    state.lossState = null;
    state.meLoadError = errorMessage(err);
    onRefresh?.();
  } finally {
    if (seq === settingsRetrySeq) {
      onBusy?.(false);
      if (trigger && trigger.isConnected) trigger.disabled = false;
    }
  }
}

function buildChatSettingsButton(isGuest, label = "채팅 설정", extraClass = "") {
  return el("button", { type: "button", className: `icon-btn${extraClass ? " " + extraClass : ""}`, "aria-label": label, title: label,
    "data-room-guide-anchor": !isGuest && label === "채팅 설정" ? "keys" : null,
    onClick: (event) => {
      const trigger = roomSidebarTrigger(event.currentTarget);
      const roomId = isGuest ? state.guestRoomId : state.currentRoomId;
      const session = state.sessionGen, view = state.roomGen;
      const valid = () => session === state.sessionGen && view === state.roomGen;
      const owner = isGuest ? null : currentParticipants().find((p) => p.is_owner);
      openChatSettings(sheets, {
        trigger,
        pushRequest:async(suffix,method,body)=>{
          if(!valid())throw new Error("room changed");
          return apiRequest("/api/rooms/"+encodeURIComponent(roomId)+"/push"+suffix,{method,body,
            ...(isGuest?{participantKey:getRoomKey(roomId)}:{spaceKey:getSpaceKey()})});
        },
        roomId, noticeMe:isGuest?state.guestMeta.meId:owner?.participant_id,
        roomName: isGuest ? state.guestMeta.roomName : currentRoom()?.name,
        ownerName: owner?.name,
        onRestartGuide: !isGuest && roomId && !state.settingsOpen && !state.dashboardOpen ? () => {
          if (valid()) roomGuide.open({ trigger });
        } : null,
        // Polling can replace the opener while the same room's sheet is still active.
        onOpenSpaceSettings: isGuest ? null : () => {
          if (valid()) openSpaceSettings(trigger);
        },
        onRename: owner ? async (name) => {
          if (!valid()) throw new Error("room changed");
          await apiRequest(`/api/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(owner.participant_id)}`,
            { method: "PATCH", spaceKey: getSpaceKey(), body: { name } });
          if (valid()) await pollCurrentRoom(false, true);
        } : null,
        onExport: roomId ? async (format) => {
          try { await exportCurrentRoom(format, roomId, isGuest, valid); }
          catch (err) {
            if (valid() && isAuthRefusal(err)) handleDefinitiveAuthRefusal(err, isGuest);
            throw err;
          }
        } : null,
      });
    },
  }, icon("settings"));
}

function callableAssistants() {
  return currentParticipants().filter((p) => p.kind === "assistant" && !p.is_owner && !p.revoked &&
    !assistantPaused(p) && !kindMeta(p).manualRelayOnly).sort(byMemberName);
}

// 사이드바 '비서' 구역. 방·참가자 구역과 같은 접기 머리글을 쓰고, 접힘 상태는 이 기기에 남긴다.
const ASSISTANT_SECTION_OPEN = "arsen-mailbox-assistant-section";
function assistantSection(shortcuts) {
  let open = true;
  try { open = localStorage.getItem(ASSISTANT_SECTION_OPEN) !== "closed"; } catch { /* 저장소가 없으면 펼친다. */ }
  const count = el("span", { className: "side-count" });
  const sync = () => { count.textContent = String(shortcuts.children.length || ""); };
  new MutationObserver(sync).observe(shortcuts, { childList: true });
  sync();
  return el("details", {
    className: "assistant-nav side-section", open,
    onToggle: (e) => {
      try { localStorage.setItem(ASSISTANT_SECTION_OPEN, e.currentTarget.open ? "open" : "closed"); } catch { /* 이번 화면에서만 유지 */ }
    },
  },
  el("summary", { className: "side-fold" }, icon("chevronDown", "icon-sm"), el("span", { className: "side-fold-label", text: "이 방의 AI 비서" }), count),
  shortcuts);
}

function renderAssistantShortcuts(box) {
  const assistants = callableAssistants();
  const signature = JSON.stringify(assistants.map(p => [p.participant_id, p.displayName]));
  if (box.dataset.roster === signature) return;
  const focused = box.contains(document.activeElement) && document.activeElement.dataset.assistant;
  box.dataset.roster = signature;
  box.replaceChildren(...assistants.map(p => el("button", { type: "button", className: "assistant-shortcut",
    dataset: { assistant: p.participant_id, initial: Array.from(p.displayName.trim())[0] ?? "" },
    title: `${p.displayName} 호명`, "aria-label": `${p.displayName} 호명` },
    el("span", { className:"assistant-shortcut-name", text: p.displayName }),
    el("span", { className:"assistant-shortcut-action", text:"호명", "aria-hidden":"true" }))));
  if (focused) ([...box.children].find(button => button.dataset.assistant === focused) ??
    box.parentElement?.querySelector(".room-group-toggle"))?.focus({ preventScroll: true });
}

function mentionText(p) {
  const qualified = p.nameSuffix || ["전체", "다들", "모두", "전원"].includes(p.name) || /^\{.*\}$/.test(p.name);
  return qualified ? `@{${p.participant_id}}` : "@" + p.displayName;
}

function openAssistantPicker(trigger, textarea, initial) {
  if (!textarea?.isConnected) return;
  const selected = new Map();
  sheets.openSheet({ trigger, title: "비서 호명", buildBody: (body, close) => {
    const note = el("p", { className: "field-hint", text: "같은 방의 참가자 모두가 봅니다. 비서를 두 명 이상 고르면 선택한 순서대로 답합니다." });
    const order = el("p", { role: "status", text: "호명할 비서를 선택하세요." });
    const apply = el("button", { type: "button", className: "btn btn-primary", disabled: true, onClick: () => {
      if (!textarea.isConnected) return close();
      const available = new Map(callableAssistants().map(p => [p.participant_id, p]));
      if ([...selected.keys()].some(id => id !== "*" && !available.has(id)) || !available.size) {
        order.textContent = "비서 상태가 바뀌었어요. 다시 열어 선택하세요."; return;
      }
      const names = selected.has("*") ? ["@전체"] : [...selected.keys()].map(id => mentionText(available.get(id)));
      const prefix = names.join(" → ") + ": ";
      if (prefix.length + textarea.value.length > textarea.maxLength) {
        order.textContent = "초안을 줄인 뒤 다시 시도하세요."; return;
      }
      textarea.setRangeText(prefix, 0, 0, "end");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      close(); textarea.focus();
    } }, "작성란에 넣기");
    const choices = el("div", { className: "assistant-choices" });
    const assistants = callableAssistants();
    for (const [id, label] of assistants.length ? [["*", "전체 호출"], ...assistants.map(p => [p.participant_id, p.displayName])] : []) {
      const button = el("button", { type: "button", className: "btn", "aria-pressed": "false", onClick: () => {
        if (selected.has(id)) selected.delete(id);
        else {
          if (id === "*") selected.clear();
          else selected.delete("*");
          selected.set(id, label);
        }
        for (const item of choices.children) item.setAttribute("aria-pressed", String(selected.has(item.dataset.id)));
        order.textContent = [...selected.values()].join(" → ") || "호명할 비서를 선택하세요.";
        apply.disabled = !selected.size;
      }, dataset: { id } }, label);
      choices.append(button);
    }
    if (!assistants.length) order.textContent = "이 방에 호출할 수 있는 비서가 없어요.";
    body.append(note, choices, order, apply);
    if (initial) [...choices.children].find(item => item.dataset.id === initial)?.click();
  } });
}

function openFormatting(trigger, textarea) {
  const start = textarea.selectionStart, end = textarea.selectionEnd;
  sheets.openSheet({ title: "메시지 서식", trigger, buildBody: (body, close) => {
    const status = el("p", { role: "status" });
    for (const [label, prefix, suffix] of [["목록", "• ", ""], ["인용", "│ ", ""], ["코드 블록", "```\n", "\n```"]]) {
      body.append(el("button", { type: "button", className: "btn", onClick: () => {
        if (!textarea.isConnected) return close();
        if (textarea.value.length + prefix.length + suffix.length > textarea.maxLength) {
          status.textContent = "초안을 줄인 뒤 다시 시도하세요."; return;
        }
        const selection = textarea.value.slice(start, end);
        textarea.setRangeText(prefix + selection + suffix, start, end, "end");
        close(); textarea.focus();
        textarea.setSelectionRange(start + prefix.length, start + prefix.length + selection.length);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      } }, label));
    }
    body.append(status);
  } });
}

function renderQuickPrompts(group, textarea) {
  const assistants = callableAssistants();
  const mentions = assistants.length ? [["@전체", "@전체"]] : [];
  for (const p of assistants) {
    const label = "@" + p.displayName;
    mentions.push([label, mentionText(p), label + " · " + p.statusLabel]);
  }
  const signature = JSON.stringify(mentions);
  if (group.dataset.prompts === signature) return;
  const focused = group.contains(document.activeElement) ? document.activeElement.textContent : null;
  group.dataset.prompts = signature;
  group.replaceChildren();

  for (const [label, text, description] of [...mentions,
    ["상태 정리", "현재 상태와 다음 할 일을 정리해 주세요."]]) {
    const chip = el("button", {
      type: "button", className: "quick-prompt",
      onFocus: e => e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" }),
      title: description ?? (label === "@전체" ? "이 방의 모든 AI 호명" : undefined),
      "aria-label": description,
      onClick: () => {
        const { value, selectionStart: start, selectionEnd: end } = textarea;
        const prefix = start > 0 && !/\s/u.test(value[start - 1]) ? " " : "";
        const suffix = end === value.length || !/\s/u.test(value[end]) ? " " : "";
        const insertion = prefix + text + suffix;
        if (value.length - (end - start) + insertion.length <= textarea.maxLength) {
          textarea.setRangeText(insertion, start, end, "end");
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
        }
        textarea.focus({ preventScroll: true });
      },
    }, label);
    group.appendChild(chip);
    if (focused === label) chip.focus({ preventScroll: true });
  }
  if (focused && !group.contains(document.activeElement)) textarea.focus({ preventScroll: true });
}

function buildComposer({ isGuest }) {
  const externalConsent = byokSendConsent();
  const textarea = el("textarea", {
    id: "composer-textarea",
    className: "composer-input",
    rows: "1",
    maxlength: "2000",
    placeholder: "메시지 입력…",
    "aria-label": "메시지 입력",
    "aria-describedby": "composer-shortcut-hint composer-audience",
  });

  const sharedHint = el("small", { id: "composer-audience", className: "shared-hint", text: "참가자 모두에게 보냅니다." });
  const shortcutHint = el("p", {
    id: "composer-shortcut-hint",
    className: "composer-hint",
    text: "Enter 보내기 · Shift+Enter 줄바꿈",
  });
  const feedback = el("p", { className: "composer-feedback", role: "alert", hidden: true });
  const prompts = el("div", { className: "quick-prompts", role: "group", "aria-label": "빠른 문구" });
  const sendBtn = el(
    "button",
    {
      type: "submit",
      className: "btn btn-primary",
      "aria-label": "보내기",
      disabled: true,
    },
    icon("send", "icon-sm"),
  );

  let sending = false, failed = false;
  const session = state.sessionGen;
  const roomView = state.roomGen;
  const imagePicker = createImagePicker(textarea, {
    available: () => state.imageUploads,
    maxBytes: () => state.imageMaxBytes,
    maxEdge: () => state.imageMaxEdge,
    active: () => session === state.sessionGen && roomView === state.roomGen && textarea.isConnected,
    getDraft: () => state.imageDraft,
    setDraft: (value) => { state.imageDraft = value; },
    changed: () => syncInputState(),
  });
  composerPicker = { refresh: () => {
    imagePicker.refresh();
    syncSendButton();
    if (!state.dashboardOpen) renderQuickPrompts(prompts, textarea);
  } };
  function syncSendButton() {
    const hasImage = state.imageUploads && Boolean(state.imageDraft);
    const providers = state.byokRoom === (isGuest ? state.guestRoomId : state.currentRoomId) ? state.byokProviders : [];
    externalConsent.refresh(providers, textarea.value, hasImage);
    sendBtn.disabled = sending || imagePicker.working || (!textarea.value.trim() && !hasImage) ||
      Boolean(validateMessageInput(textarea.value));
  }
  function syncInputState() {
    const val = textarea.value;
    textarea.rows = 1;
    if (val) {
      const newlineRows = val.split("\n").length;
      const size = getComputedStyle(textarea);
      const padding = parseFloat(size.paddingTop) + parseFloat(size.paddingBottom);
      const wrapRows = Math.max(1, Math.round((textarea.scrollHeight - padding) / parseFloat(size.lineHeight)));
      textarea.rows = Math.min(6, Math.max(newlineRows, wrapRows));
    }
    const err = val.trim() ? validateMessageInput(val) : "";
    feedback.textContent = err;
    feedback.hidden = !err;
    syncSendButton();
  }

  const saved = !isGuest ? state.ownerWorkspace?.views.get(state.currentRoomId) : null;
  if (saved) {
    textarea.value = saved.text;
    textarea.setSelectionRange(saved.start ?? saved.text.length, saved.end ?? saved.text.length);
  }
  textarea.addEventListener("input", () => {
    externalConsent.reset();
    syncInputState();
    if (!isGuest) captureOwnerRoomView(false);
  });
  textarea.addEventListener("keydown", (e) => {
    const submit = shouldSubmitMessage(e);
    if (submit) {
      e.preventDefault();
      if (!e.repeat && !sendBtn.disabled) form.requestSubmit();
    }
  });

  const form = el(
    "form",
    {
      className: "composer-wrap",
      onSubmit: async (e) => {
        e.preventDefault();
        if (sending || imagePicker.working) return;
        const raw = textarea.value;
        const err = validateMessageInput(raw);
        const image = state.imageDraft?.blob;
        const reply = state.replyTo?.id ?? null;
        // 스레드 답장은 방을 옮길 때 답장 대상을 임시 글에 남기지 않는다. 보낸 뒤 정리할 때도 대상 없음으로 견준다.
        const savedReply = state.replyTo?.thread ? null : reply;
        if (err || (!raw.trim() && !image)) return;
        if (image && !state.imageUploads) {
          feedback.textContent = errorMessage({ code: "image_disabled" });
          feedback.hidden = false;
          return;
        }

        const roomId = isGuest ? state.guestRoomId : state.currentRoomId;
        if (!roomId) return;
        const generation = state.sessionGen;
        const view = state.roomGen;
        sending = true;
        failed = false;
        sendBtn.disabled = true;
        imagePicker.lock(true);
        const auth = isGuest ? { participantKey: getRoomKey(roomId) } : { spaceKey: getSpaceKey() };
        if (image) {
          feedback.textContent = "올리는 중…";
          feedback.hidden = false;
        }
        try {
          const caption = raw.trim();
          const sent = image
            ? await postImage(roomId, auth, image, caption, reply)
            : await apiRequest(`/api/rooms/${encodeURIComponent(roomId)}/messages`, {
              method: "POST",
              ...auth,
              body: {
                text: caption,
                ...(externalConsent.providers() ? { byok_send: externalConsent.providers() } : {}),
                ...(reply ? { reply_to: reply } : {}),
              },
            });
          if (generation !== state.sessionGen) return;
          if (view !== state.roomGen) {
            const workspace = !isGuest && state.ownerWorkspace;
            const saved = workspace?.views.get(roomId);
            // 보낸 글과 같은 임시 글만 지운다. 그 뒤에 다른 글에 답장으로 다시 쓴 임시 글은 대상이 달라 남는다.
            if (saved?.text === raw && saved.reply === savedReply && workspace.attachments.get(roomId) === image) {
              workspace.views.set(roomId, { ...saved, text: "", reply: null });
              workspace.attachments.delete(roomId);
              saveOwnerRoomViews(workspace);
            }
            // 응답이 오기 전에 같은 방으로 돌아와 있으면, 되살아난 입력란에 남은 보낸 글도 비운다(글만 보낸 경우).
            const live = document.getElementById("composer-textarea");
            if (workspace && !image && !state.imageDraft && state.currentRoomId === roomId && live?.value === raw &&
                !state.replyTo?.thread && (state.replyTo?.id ?? state.restoreRoomView?.reply ?? null) === savedReply) {
              live.value = "";
              live.dispatchEvent(new Event("input", { bubbles: true }));
              state.replyTo = null;
              if (state.restoreRoomView) state.restoreRoomView.reply = null;
              syncReplyBar();
            }
            return;
          }
          if (!isGuest) applySentRoomPreview(sent, caption, Boolean(image));
          imagePicker.clear();
          externalConsent.reset();
          textarea.value = "";
          textarea.rows = 1;
          if (!state.replyTo?.thread) {
            state.replyTo = null;
            thread?.retarget();
          }
          syncReplyBar();
          syncInputState();
          if (!isGuest) captureOwnerRoomView();
          await pollCurrentRoom(false);
        } catch (ex) {
          if (generation !== state.sessionGen || view !== state.roomGen) return;
          failed = true;
          if (isAuthRefusal(ex)) {
            handleDefinitiveAuthRefusal(ex, isGuest);
            return;
          }
          feedback.textContent = errorMessage(ex);
          feedback.hidden = false;
        } finally {
          sending = false;
          if (generation === state.sessionGen && view === state.roomGen) {
            imagePicker.lock(false);
            syncSendButton();
            if (!failed) feedback.hidden = true;
          }
        }
      },
    },
    el("div", { id: "composer-reply-bar", className: "reply-bar", hidden: true }),
    imagePicker.bar,
    el("div", { className: "composer-tools composer-tools-sorted" },
      el("button", { type: "button", className: "quick-prompt composer-mention", onClick: e =>
        openAssistantPicker(e.currentTarget, textarea) }, "비서 호명"),
      el("details", { className: "composer-extra" },
        el("summary", { className: "quick-prompt" }, "작성 도구", icon("chevronDown", "icon-sm")),
        el("div", { className: "composer-extra-panel" },
          el("button", { type: "button", className: "quick-prompt format-trigger", onClick: e =>
            openFormatting(e.currentTarget, textarea) }, "서식"), prompts))),
    el("div", { className: "composer-row", role: "group", "aria-label": "메시지 작성" },
      ...imagePicker.buttons, buildDocumentButton(sheets, textarea), textarea, sendBtn),
    externalConsent.field,
    el("div", { className: "composer-notes" }, sharedHint, shortcutHint),
    imagePicker.status,
    feedback,
  );

  syncSendButton();
  renderQuickPrompts(prompts, textarea);
  const presentationRoom = isGuest ? state.guestRoomId : state.currentRoomId;
  const credentials = isGuest ? { participantKey: getRoomKey(presentationRoom) } : { spaceKey: getSpaceKey() };
  if (presentationRoom && (credentials.participantKey || credentials.spaceKey)) {
    apiRequest(`/api/rooms/${encodeURIComponent(presentationRoom)}/presentation`, credentials).then(presentation => {
      if (!form.isConnected || session !== state.sessionGen || roomView !== state.roomGen) return;
      mountRoomTools(form, presentation, () => currentParticipants().map(p => p.name), text => {
        if (!form.isConnected || textarea.value.trim() || sending || imagePicker.working ||
            session !== state.sessionGen || roomView !== state.roomGen) return false;
        textarea.value = text;
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        textarea.focus();
        return true;
      });
    }).catch(() => { /* Ordinary room access and the default composer remain available. */ });
  }
  return form;
}

/** 화면 8: 설정 패널 */
function buildSpacePolicy(me, statusNote, postsUsage, onRetry = (btn) => reloadSpaceSettings(btn)) {
  const loaded = hasLoadedSpacePolicy(me);
  const rooms = el("input", { id: "space-room-limit", type: "number", className: "input", min: 1, max: 30, value: loaded ? me.room_limit : "", disabled: !loaded, required: true });
  const people = el("input", { id: "space-participant-limit", type: "number", className: "input", min: 1, max: 50, value: loaded ? me.participant_limit : "", disabled: !loaded, required: true });
  const maxPosts = me?.limits?.max_messages_per_day ?? SPACE_LIMITS.messages_per_day;
  const posts = el("input", { id: "space-daily-post-limit", type: "number", className: "input", min: 1, max: maxPosts,
    value: loaded ? (me.daily_post_limit ?? SPACE_LIMITS.messages_per_day) : "", disabled: !loaded || !me?.limits?.max_messages_per_day, required: true });
  const retention = el("select", { id: "space-retention", className: "select", disabled: !loaded },
    ...(!loaded ? [el("option", { value: "", text: "불러오지 못함" })] : []),
    ...[["permanent", "영구 (자동 만료 없음)"], ["90", "90일"], ["30", "30일"], ["7", "7일"]]
      .map(([value, text]) => el("option", { value, text })));
  const daysValue = (days) => days === null ? "permanent" : String(days ?? 30);
  retention.value = loaded ? daysValue(me.retention_days) : "";
  const save = el("button", { type: "submit", className: "btn", disabled: !loaded }, "공간 정책 저장");
  const loadErrorNotice = !loaded ? el("div", { className: "doc-list" },
    el("div", { className: "banner banner-danger", role: "alert" },
      el("span", { text: state.meLoadError ? `현재 공간 설정을 불러오지 못했습니다. (${state.meLoadError})` : "현재 공간 설정을 불러오지 못했습니다." })),
    el("p", { className: "field-hint", text: "기존 정책이 덮어써지지 않도록 실제 값을 불러온 뒤에만 저장할 수 있습니다." }),
    el("div", { className: "action-row" },
      el("button", { type: "button", className: "btn", dataset: { settingsRetry: "1" }, onClick: (e) => onRetry(e.currentTarget) }, "다시 시도"))) : null;
  return el("section", { className: "settings-card" },
    el("h2", { text: "공간 상한과 보관 기간" }),
    el("p", { className: "field-hint", text: "만료 글은 바로 숨기고 정기 작업에서 삭제합니다. 무기한도 직접 삭제할 수 있습니다. 글 한 건은 말풍선에서, 방 전체 글은 방 설정에서 지우세요." }),
    loadErrorNotice,
    el("form", { className: "field", onSubmit: async (e) => {
      e.preventDefault();
      if (!hasLoadedSpacePolicy(state.meInfo)) {
        statusNote.textContent = "현재 공간 설정을 불러온 뒤에 저장할 수 있습니다. 다시 시도해 주세요.";
        return;
      }
      const before = state.meInfo.retention_days;
      const after = retention.value === "permanent" ? null : Number(retention.value);
      const shorter = (after ?? Infinity) < (before === null ? Infinity : before ?? 30);
      if (shorter && !window.confirm("새 보관 기간보다 오래된 글은 즉시 조회와 내보내기에서 제외되고 정리 작업에서 삭제됩니다. 단축할까요?")) return;
      const session = state.sessionGen;
      save.disabled = true;
      try {
        const updated = await apiRequest("/api/me", { method: "PATCH", spaceKey: getSpaceKey(), body: {
          room_limit: rooms.valueAsNumber, participant_limit: people.valueAsNumber, retention_days: after,
          ...(posts.disabled ? {} : { daily_post_limit: posts.valueAsNumber }),
          ...(shorter ? { confirm: "보관 기간 단축" } : {}),
        } });
        if (session !== state.sessionGen) return;
        state.meInfo = { ...state.meInfo, ...updated, limits: { ...state.meInfo?.limits,
          rooms: updated.room_limit, participants: updated.participant_limit, retention_days: updated.retention_days,
          messages_per_day: updated.daily_post_limit ?? state.meInfo?.limits?.messages_per_day ?? SPACE_LIMITS.messages_per_day } };
        postsUsage.textContent = `${state.meInfo.usage?.messages_today ?? "—"} / ${state.meInfo.limits.messages_per_day}`;
        state.retentionDays = updated.retention_days;
        state.retentionRevision = updated.retention_revision;
        pruneExpiredMessagesNow();
        statusNote.textContent = "공간 정책을 저장했습니다.";
      } catch (err) {
        if (session !== state.sessionGen) return;
        if (isAuthRefusal(err)) handleDefinitiveAuthRefusal(err, false);
        else statusNote.textContent = errorMessage(err);
      } finally { save.disabled = !hasLoadedSpacePolicy(state.meInfo); }
    } },
      el("label", { for: "space-room-limit", text: "공간당 방 상한 (1–30)" }), rooms,
      el("label", { for: "space-participant-limit", text: "방당 인원 상한 (1–50)" }), people,
      el("p", { className: "field-hint", text: "방장과 폐기된 참가자 자리도 인원에 포함됩니다. 상한을 내려도 기존 방과 참가자는 유지됩니다." }),
      el("label", { for: "space-daily-post-limit", text: `공간당 하루 글 상한 (1–${maxPosts})` }), posts,
      el("label", { for: "space-retention", text: "글 보관 기간" }), retention, save,
      statusNote,
    ));
}

function buildUsageGrid(me, postsUsage) {
  const loaded = hasLoadedSpacePolicy(me);
  const limits = me?.limits || SPACE_LIMITS;
  const usage = me?.usage ?? {};
  const capacity = usage.service_capacity;
  const capacityLabels = { normal: "정상", read_only: "쓰기 제한", slow_reads: "빈 조회 간격 연장", closed: "오늘 마감" };
  return el(
    "div",
    { className: "usage-grid" },
    el(
      "div",
      { className: "usage-stat" },
      el("div", { className: "usage-stat-label", text: "만든 방" }),
      el("div", { className: "usage-stat-val", text: `${usage.rooms ?? state.rooms.length} / ${loaded ? limits.rooms : "—"}` }),
    ),
    el(
      "div",
      { className: "usage-stat" },
      el("div", { className: "usage-stat-label", text: "오늘 보낸 글" }),
      postsUsage,
    ),
    el(
      "div",
      { className: "usage-stat" },
      el("div", { className: "usage-stat-label", text: "방당 참가자 한도" }),
      el("div", { className: "usage-stat-val", text: loaded ? `최대 ${limits.participants}명` : "—" }),
    ),
    el(
      "div",
      { className: "usage-stat" },
      el("div", { className: "usage-stat-label", text: "대화 보관" }),
      el("div", { className: "usage-stat-val", text: !loaded ? "—" : limits.retention_days === null ? "영구" : `${limits.retention_days}일` }),
    ),
    Number.isFinite(usage?.image_storage_bytes) ? el("div", { className: "usage-stat" },
      el("div", { className: "usage-stat-label", text: "이미지 저장량" }),
      el("div", { className: "usage-stat-val", text: `${formatImageBytes(usage.image_storage_bytes)} / ${formatImageBytes(limits.image_storage_bytes)}` }),
      el("div", { className: "usage-stat-label", text: `오늘 ${usage.images_today} / ${limits.images_per_day}장 · 한 장 ${formatImageBytes(limits.image_max_bytes)}까지` }),
    ) : null,
    capacity ? el("div", { className: "usage-stat" },
      el("div", { className: "usage-stat-label", text: "오늘 우편함 서비스 사용량 (추정)" }),
      el("div", { className: "usage-stat-val", text: `${capacity.percent}% · ${capacityLabels[capacity.stage] ?? "상태 확인 중"}` }),
    ) : null,
  );
}

function buildSettingsPane() {
  const me = state.meInfo;
  const nickname = nicknameInput("settings-nickname", me?.nickname ?? "");
  const nickStatus = el("p", { className: "field-hint", role: "status" });
  const saveNick = el("button", { type: "submit", className: "btn", text: "닉네임 저장" });
  const lossStatus = el("p", { role: "status", text: lossNotice(state.lossState) });
  const nickForm = el("form", { className: "settings-card", onSubmit: async (e) => {
    e.preventDefault();
    const session = state.sessionGen;
    saveNick.disabled = true;
    try {
      const result = await apiRequest("/api/me/nickname", { method: "PATCH", spaceKey: getSpaceKey(), body: { nickname: nickname.value } });
      if (session !== state.sessionGen) return;
      if (state.meInfo) state.meInfo.nickname = result.nickname;
      nickname.value = result.nickname ?? "";
      nickStatus.textContent = result.nickname ? "공간 닉네임을 저장했습니다." : "공간 닉네임을 비웠습니다.";
    } catch (err) {
      if (session !== state.sessionGen) return;
      if (isAuthRefusal(err)) handleDefinitiveAuthRefusal(err, false);
      else nickStatus.textContent = errorMessage(err);
    } finally { saveNick.disabled = false; }
  } }, el("h2", { text: "공간 닉네임과 열쇠 분실" }),
    el("label", { for: "settings-nickname", text: "공간 닉네임 (선택)" }), nickname,
    el("p", { className: "field-hint", text: nicknameHint }), saveNick, nickStatus,
    el("a", { href: "/help.html#lost-keys", text: "열쇠·복구 코드를 모두 잃었을 때" }),
    lossStatus);
  const policyLoaded = hasLoadedSpacePolicy(me);
  const limits = me?.limits || SPACE_LIMITS;
  const postsUsage = el("div", { id: "settings-messages-today", className: "usage-stat-val",
    text: `${me?.usage?.messages_today ?? "—"} / ${policyLoaded ? limits.messages_per_day : "—"}` });

  const statusNote = el("p", { className: "field-hint", role: "status", "aria-live": "polite" });
  const onceResultSlot = el("div", { className: "doc-list" });

  const rememberToggle = el("input", { type: "checkbox", checked: isSpaceRemembered() });
  rememberToggle.addEventListener("change", () => {
    setSpaceRemember(rememberToggle.checked);
    statusNote.textContent = rememberToggle.checked
      ? "이 기기 브라우저에 공간 열쇠를 저장했습니다."
      : "이 기기의 저장된 열쇠를 비웠습니다(현재 탭을 닫으면 다시 링크로 열어야 합니다).";
  });

  // 공간 키 재발급 (보안 수칙 2: 세대 증가 후 열쇠 교체)
  const rotateBtn = makeTwoStepButton(
    "공간 열쇠 재발급",
    "한 번 더 누르면 이전 공간 열쇠 즉시 무효화 및 재발급",
    "btn",
    async () => {
      bumpSessionGen();
      const generation = state.sessionGen;
      try {
        const res = await apiRequest("/api/me/rotate", {
          method: "POST",
          spaceKey: getSpaceKey(),
          body: {},
        });
        if (generation === state.sessionGen && res?.key) {
          setSpaceKey(res.key);
          const nextLink = `${window.location.origin}/app#k=${encodeURIComponent(res.key)}`;
          const keyBox = el("div", { className: "key-box", tabindex: "-1", text: nextLink });
          onceResultSlot.replaceChildren(
            el(
              "div",
              { className: "banner banner-warn" },
              el("span", { text: "새 공간 열쇠입니다(1회 표시). 반드시 지금 복사해 보관하세요." }),
            ),
            keyBox,
            el(
              "button",
              {
                type: "button",
                className: "btn btn-primary",
                onClick: async () => {
                  try {
                    await copyToClipboard(nextLink);
                    statusNote.textContent = "새 공간 열쇠를 복사했습니다.";
                  } catch {
                    selectElementText(keyBox);
                    statusNote.textContent = "자동 복사에 실패했습니다. 선택된 위 상자의 내용을 직접 복사해 주세요.";
                  }
                },
              },
              icon("copy", "icon-sm"),
              "새 공간 열쇠 복사",
            ),
          );
        }
      } catch (err) {
        if (generation !== state.sessionGen) return;
        if (isAuthRefusal(err)) return handleDefinitiveAuthRefusal(err, false);
        statusNote.textContent = errorMessage(err);
      }
    },
  );

  // 복구 코드 다시 만들기
  const regenRecoveryBtn = makeTwoStepButton(
    "복구 코드 다시 만들기",
    "한 번 더 누르면 기존 복구 코드 무효화 및 10개 재발급",
    "btn",
    async () => {
      const generation = state.sessionGen;
      try {
        const res = await apiRequest("/api/me/recovery-codes", {
          method: "POST",
          spaceKey: getSpaceKey(),
          body: {},
        });
        if (generation !== state.sessionGen) return;
        const codes = Array.isArray(res?.recovery_codes) ? res.recovery_codes : [];
        if (codes.length) {
          const recoveryList = el(
            "ol",
            { className: "recovery-grid", tabindex: "-1" },
            ...codes.map((c, i) =>
              el(
                "li",
                { className: "recovery-item" },
                el("span", { className: "recovery-num", text: `${i + 1}.` }),
                el("span", { text: c }),
              ),
            ),
          );
          onceResultSlot.replaceChildren(
            el("p", { className: "field-label", text: "새 복구 코드 10개 (1회 표시)" }),
            recoveryList,
            el(
              "div",
              { className: "action-row" },
              el(
                "button",
                {
                  type: "button",
                  className: "btn",
                  onClick: async () => {
                    try {
                      await copyToClipboard(codes.join("\n"));
                      statusNote.textContent = "새 복구 코드를 복사했습니다.";
                    } catch {
                      selectElementText(recoveryList);
                      statusNote.textContent = "자동 복사에 실패했습니다. 선택된 복구 코드를 직접 복사하거나 txt 저장을 이용해 주세요.";
                    }
                  },
                },
                icon("copy", "icon-sm"),
                "복구 코드 복사",
              ),
              el(
                "button",
                {
                  type: "button",
                  className: "btn",
                  onClick: () =>
                    downloadTextFile("arsen-mailbox-recovery-codes.txt", codes.join("\n") + "\n"),
                },
                icon("download", "icon-sm"),
                "txt 저장",
              ),
            ),
          );
        }
      } catch (err) {
        if (generation !== state.sessionGen) return;
        if (isAuthRefusal(err)) return handleDefinitiveAuthRefusal(err, false);
        statusNote.textContent = errorMessage(err);
      }
    },
  );

  // 공간 삭제 확인 입력
  const deleteConfirmInput = el("input", {
    id: "space-delete-confirm",
    className: "input",
    type: "text",
    autocomplete: "off",
    placeholder: "삭제하려면 '삭제' 두 글자를 입력하세요",
  });
  const deleteBtn = el(
    "button",
    { type: "submit", className: "btn btn-danger", disabled: true },
    icon("trash", "icon-sm"),
    "공간 영구 삭제",
  );
  deleteConfirmInput.addEventListener("input", () => {
    deleteBtn.disabled = deleteConfirmInput.value.trim() !== "삭제";
  });

  const deleteForm = el(
    "form",
    {
      className: "doc-list",
      onSubmit: async (e) => {
        e.preventDefault();
        if (deleteConfirmInput.value.trim() !== "삭제") return;
        const generation = state.sessionGen;
        deleteBtn.disabled = true;
        try {
          await apiRequest("/api/me", {
            method: "DELETE",
            spaceKey: getSpaceKey(),
            body: { confirm: "삭제" },
          });
          if (generation === state.sessionGen) closeSpace();
        } catch (err) {
          if (generation !== state.sessionGen) return;
          statusNote.textContent = errorMessage(err);
          deleteBtn.disabled = false;
        }
      },
    },
    el(
      "div",
      { className: "field" },
      el("label", {
        className: "field-label",
        for: "space-delete-confirm",
        text: "공간 삭제 확인 ('삭제' 입력)",
      }),
      deleteConfirmInput,
      el("span", {
        className: "field-hint",
        text: "공간을 닫으면 모든 방 접근과 참가자 열쇠가 즉시 차단됩니다. 남은 데이터는 24시간 뒤부터 정기 작업에서 나누어 삭제합니다.",
      }),
    ),
    deleteBtn,
  );

  const topLoadErrorCard = el("section", { className: "settings-card", hidden: policyLoaded });
  const usageSlot = el("div");
  const policyStatusNote = el("p", { className: "field-hint", role: "status", "aria-live": "polite" });
  const policyCard = el("section", { className: "settings-card" });
  let pane = null;

  function setRetryBusy(busy) {
    if (!pane?.isConnected) return;
    pane.querySelectorAll("[data-settings-retry]").forEach((btn) => { btn.disabled = busy; });
  }

  function renderLoadedSections() {
    const currentMe = state.meInfo;
    const loaded = hasLoadedSpacePolicy(currentMe);
    const currentLimits = currentMe?.limits || SPACE_LIMITS;
    postsUsage.textContent = `${currentMe?.usage?.messages_today ?? "—"} / ${loaded ? currentLimits.messages_per_day : "—"}`;
    usageSlot.replaceChildren(buildUsageGrid(currentMe, postsUsage));
    if (loaded) {
      topLoadErrorCard.replaceChildren();
      topLoadErrorCard.hidden = true;
      lossStatus.textContent = lossNotice(state.lossState);
      if (!nickname.value && currentMe.nickname) nickname.value = currentMe.nickname;
    } else {
      topLoadErrorCard.hidden = false;
      topLoadErrorCard.replaceChildren(
        el("div", { className: "banner banner-danger", role: "alert" },
          el("span", { text: state.meLoadError ? `공간 설정을 불러오지 못했습니다. (${state.meLoadError})` : "공간 설정을 불러오지 못했습니다." })),
        el("p", { className: "field-hint", text: "공간 정책 저장은 실제 설정을 불러온 뒤 사용할 수 있습니다. 열쇠 재발급·복구 코드·공간 삭제는 바로 이용할 수 있습니다." }),
        el("div", { className: "action-row" },
          el("button", { type: "button", className: "btn", dataset: { settingsRetry: "1" }, onClick: (e) => onRetry(e.currentTarget) }, "다시 시도")),
      );
    }
    const nextPolicy = buildSpacePolicy(currentMe, policyStatusNote, postsUsage, onRetry);
    const existingHeading = policyCard.querySelector("h2");
    if (existingHeading) {
      policyCard.replaceChildren(existingHeading, ...[...nextPolicy.childNodes].slice(1));
    } else {
      policyCard.replaceChildren(...nextPolicy.childNodes);
    }
  }

  function onRetry(trigger) {
    void reloadSpaceSettings(trigger, () => {
      if (pane?.isConnected) renderLoadedSections();
    }, setRetryBusy);
  }

  renderLoadedSections();

  pane = el(
    "section",
    { id: "main-focus", tabindex: "-1", className: "settings-pane", "aria-labelledby": "settings-heading" },
    el(
      "header",
      { className: "pane-topbar" },
      el(
        "div",
        { className: "chat-header-left" },
        el(
          "button",
          {
            type: "button",
            className: "btn btn-ghost",
            onClick: () => {
              state.settingsOpen = false;
              renderApp();
              if (state.currentRoomId) pollCurrentRoom(false);
            },
          },
          icon("arrowLeft", "icon-sm"),
          "돌아가기",
        ),
        el("h1", { id: "settings-heading", className: "pane-title", text: "설정" }),
      ),
    ),
    el(
      "div",
      { className: "settings-scroll" },
      topLoadErrorCard,
      nickForm,
      el(
        "section",
        { className: "settings-card" },
        el("h2", { text: "화면 테마" }),
        buildThemeSelector("테마 선택"),
        el("p", { className: "field-hint",
          text: "대화 스킨·글자 크기는 방 화면 메뉴의 ‘채팅 설정’에서 바꿉니다. 이 화면은 공간 열쇠·한도·테마를 다룹니다." }),
      ),
      el(
        "section",
        { className: "settings-card" },
        el("h2", { text: "사용량과 한도" }),
        usageSlot,
      ),
      policyCard,
      el(
        "section",
        { className: "settings-card" },
        el("h2", { text: "열쇠와 복구 관리" }),
        el(
          "label",
          { className: "check-row" },
          rememberToggle,
          el("span", { text: "이 기기에 공간 열쇠 기억하기" }),
        ),
        el(
          "div",
          { className: "action-row" },
          el("button",{className:"btn",type:"button",text:"내 방 목록",onClick:()=>navigateTo("/my-rooms")}),
          el("button",{className:"btn",type:"button",text:"공용 기기 열쇠·초안 비우기",onClick:forgetDevice}),
          rotateBtn,
          regenRecoveryBtn,
          el(
            "button",
            {
              type: "button",
              className: "btn",
              onClick: closeSpace,
            },
            "이 탭에서 열쇠 닫기",
          ),
        ),
        onceResultSlot,
        statusNote,
      ),
      el(
        "section",
        { className: "settings-card" },
        el("h2", { text: "홈 화면 추가 · 도움말 · 개인정보" }),
        buildHomeInstallGuide(),
        el(
          "div",
          { className: "action-row" },
          el("a", { className: "btn", href: "/account", text: "내 계정" }),
          el("a", { className: "btn", href: "/store", text: "스토어" }),
          el("a", { className: "btn", href: "/help.html#guide", text: "도움말 보기" }),
          el("a", { className: "btn", href: "/help.html#privacy", text: "개인정보·이용 안내" }),
        ),
      ),
      el(
        "section",
        { className: "settings-card" },
        el("h2", { text: "공간 삭제" }),
        deleteForm,
      ),
    ),
  );
  // 구역 목차: 긴 설정에서 원하는 구역으로 바로 간다.
  const scroll = pane.querySelector(".settings-scroll");
  const sections = [...scroll.querySelectorAll(":scope > .settings-card")].filter(card => card.querySelector("h2"));
  if (sections.length > 2) {
    scroll.prepend(el("nav", { className: "settings-toc", "aria-label": "설정 구역" },
      ...sections.map(card => {
        const heading = card.querySelector("h2");
        heading.tabIndex = -1;
        const shortLabel = {
          "공간 상한과 보관 기간": "상한·보관",
          "공간 닉네임과 열쇠 분실": "닉네임·분실",
          "화면 테마": "테마",
          "사용량과 한도": "사용량",
          "열쇠와 복구 관리": "열쇠 관리",
          "홈 화면 추가 · 도움말 · 개인정보": "도움말",
          "공간 삭제": "공간 삭제",
        }[heading.textContent.trim()] || heading.textContent;
        return el("button", { type: "button", className: "settings-toc-item", text: shortLabel,
          "aria-label": heading.textContent.trim(),
          onClick: () => { card.scrollIntoView({ block: "start", behavior: "instant" }); heading.focus({ preventScroll: true }); } });
      })));
  }
  return pane;
}

const compactRoomLayout = window.matchMedia("(max-width: 960px), (max-height: 500px) and (max-width: 1100px)");

function closeRoomDrawer(drawer) {
  if (!drawer?.open) return;
  const sidebar = drawer.querySelector(".rooms-pane");
  drawer.close();
  drawer.before(sidebar);
  const utility = drawer.querySelector(".room-utility");
  if (utility) drawer.parentElement.append(utility);
  const opener = document.getElementById("rooms-drawer-toggle");
  opener?.setAttribute("aria-expanded", "false");
  opener?.focus({ preventScroll: true });
}

compactRoomLayout.addEventListener("change", (e) => {
  if (!e.matches) closeRoomDrawer(document.getElementById("rooms-drawer"));
  placeHeaderActionsCurrent?.();
});

// 개편 3차(F15): 휴대폰 위쪽 줄은 뒤로·방 이름·메뉴 단추 하나만 두고,
// 공간 보기·방 도구 항목은 메뉴 안으로 옮긴다. PC에서는 지금처럼 펼쳐 둔다.
// 화면 크기가 바뀌면 지금 그려진 화면의 자리 옮기기를 다시 실행한다.
let placeHeaderActionsCurrent = null;

// 개편 3차(F19): 하위 화면(시트·대화상자)이 열리면 방 도구 목록과 메뉴는 접어 한 겹만 보이게 한다.
// 닫으면 방 도구로 돌아가지 않고 대화 화면이 바로 보인다.
function closeRoomLayers() {
  const panel = document.getElementById("room-tools");
  if (panel && !panel.hidden && !panel.closest("#workspace-menu-panel")) {
    panel.hidden = true;
    document.querySelector(".room-tools-toggle")?.setAttribute("aria-expanded", "false");
  }
  const menu = document.getElementById("workspace-menu-panel");
  if (menu && !menu.hidden) {
    menu.hidden = true;
    document.querySelector(".workspace-menu-toggle")?.setAttribute("aria-expanded", "false");
  }
}
new MutationObserver((records) => {
  for (const record of records) {
    const nodes = record.type === "attributes" ? [record.target] : [...record.addedNodes];
    for (const node of nodes) {
      if (!(node instanceof Element)) continue;
      const layer = node.matches?.("dialog[open], .sheet-panel") ? node
        : node.querySelector?.("dialog[open], .sheet-panel");
      if (layer && !layer.closest("#room-tools, #workspace-menu-panel")) { closeRoomLayers(); return; }
    }
  }
}).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });

function roomSidebarTrigger(trigger) {
  const drawer = trigger.closest("#rooms-drawer");
  if (!drawer) return trigger;
  closeRoomDrawer(drawer);
  return document.getElementById("rooms-drawer-toggle");
}

function buildRoomNavigation(className, showView, openSettings) {
  const buttons = [
    ["chat", "대화", "mail"],
  ].map(([view, label, glyph]) => el("button", {
    type: "button", className: "room-nav-item",
    dataset: { mailboxView: view },
    "aria-current": !state.settingsOpen && !state.dashboardOpen ? "page" : "false",
    onClick: () => showView(view),
  }, icon(glyph, "icon-sm"), el("span", { text: label })));
  return el("nav", { className, "aria-label": "우편함 탐색" }, buttons,
    openSettings ? el("button", { type: "button", className: "room-nav-item", "data-room-guide-anchor": "keys",
      "aria-current": state.settingsOpen ? "page" : "false", onClick: (e) => { if (!state.settingsOpen) openSettings(e.currentTarget); } },
      icon("settings", "icon-sm"), "설정") : null);
}

function openRoomFeedback(auth, trigger, notify, type) {
  sheets.openSheet({
    title: type === "bug" ? "버그 신고" : type === "suggestion" ? "의견 보내기" : "버그·제안",
    initialFocus: type ? "#feedback-content" : "#feedback-type", trigger,
    buildBody: body => {
      const form = feedbackPanel(createTurnstileControl, auth, notify);
      if (type) form.querySelector("#feedback-type").value = type;
      body.append(form);
    },
    onDispose: disposeTurnstile,
  });
}

function scopedFeedback(auth) {
  return feedbackButton(auth, (trigger, notify) => openRoomFeedback(auth, trigger, notify));
}

function roomUtility(auth) {
  return el("nav", { className: "room-utility", "aria-label": "소식과 의견" },
    ...communityDestinations.filter(([label]) => ["카톡 공지방", "카톡 대화방", "Threads"].includes(label))
      .map(([label, address]) => el("a", { text: label, href: address + "?from=mailbox",
        target: "_blank", rel: "noopener noreferrer", "aria-label": label + " (새 창)" })),
    ...[["bug", "버그 신고"], ["suggestion", "의견 보내기"]].map(([type, label]) =>
      el("button", { type: "button", text: label,
        onClick: e => openRoomFeedback(auth, roomSidebarTrigger(e.currentTarget), undefined, type) })));
}

function renderOwnerApp() {
  closeRoomDrawer(document.getElementById("rooms-drawer"));
  clearNode(appRoot);
  const spaceKey = getSpaceKey();

  if (!spaceKey) {
    // 열쇠 없이 /app 에 접근한 경우 깔끔한 안내·복구 화면 제공
    const input = el("input", {
      id: "app-unlock-input",
      className: "input",
      type: "password",
      autocomplete: "off",
    autocapitalize: "none",
    autocorrect: "off",
    spellcheck: "false",
      placeholder: "공간 열쇠 붙여 넣기 (#k=ams_…)",
    });
    const rememberBox = el("input", { type: "checkbox" });
    const errText = el("p", { className: "composer-feedback", role: "alert", hidden: !state.statusBanner });
    if (state.statusBanner) errText.textContent = state.statusBanner.text;

    appRoot.appendChild(
      el(
        "div",
        { className: "public-page" },
        el(
          "header",
          { className: "public-header" },
          el("a", { className: "brand-lockup", href: "/" }, el("span", { className: "brand-mark-box" }, icon("mail")), el("span", { text: BRAND_NAME })),
          el("div", { className: "action-row" }, buildHeaderThemeSwitch("테마"), feedbackLink(true)),
        ),
        el(
          "main",
          { id: "main-focus", tabindex: "-1" },
          el(
            "form",
            {
              className: "flow-card app-unlock-card",
              onSubmit: (e) => {
                e.preventDefault();
                if (isAllUppercaseKeyInput(input.value)) {
                  input.value = "";
                  errText.textContent = "열쇠가 모두 대문자로 바뀌어 있습니다. 원래 열쇠를 다시 복사해 붙여 넣어 주세요.";
                  errText.hidden = false;
                  return;
                }
                const parsed = parsePastedKeyInput(input.value);
                input.value = "";
                if (!parsed || parsed.type !== "space") {
                  errText.textContent = "올바른 공간 열쇠(#k=ams_...)를 붙여 넣어 주세요. 앞머리(ams_/amk_) 뒤 글자는 대소문자를 구분하니, 그대로 붙여 넣었는지 확인해 주세요.";
                  errText.hidden = false;
                  return;
                }
                setSpaceKey(parsed.key, rememberBox.checked);
                state.statusBanner = null;
                loadSpaceBootstrap();
              },
            },
            el("h1", { text: pendingRoomGift ? "방 선물이 도착했어요" : "공간 열쇠가 필요해요" }),
            el("p", {
              className: "field-hint",
              text: pendingRoomGift ? "방을 받을 내 공간을 먼저 열어 주세요. 공간이 없다면 초대 코드로 새 공간을 만들 수 있습니다." :
                "보안을 위해 열쇠는 주소창에 남지 않으며 기본값으로 기기에 저장되지 않습니다. 계정 로그인과 별도로, 저장해 둔 공간 열쇠로 열거나 아래에 붙여 넣으세요.",
            }),
            el("a", { className: "btn", href: "https://arsen-ai.com/ai-assistants/setup/", referrerpolicy: "no-referrer", text: "AI 비서 설치 가이드" }),
            pendingRoomGift ? null : firstSteps(),
            errText,
            el(
              "div",
              { className: "field" },
              el("label", { className: "field-label", for: "app-unlock-input", text: "공간 열쇠" }),
              input,
            ),
            el("label", { className: "check-row" }, rememberBox, el("span", { text: "이 기기에 열쇠 기억하기" })),
            el("button", { type: "submit", className: "btn btn-primary btn-block" }, "내 공간 열기"),
            communityLinks(),
            el(
              "div",
              { className: "action-row" },
              el(
                "button",
                {
                  type: "button",
                  className: "btn",
                  onClick: () => {
                    state.landingStep = "create";
                    navigateTo("/");
                  },
                },
                "새 공간 만들기",
              ),
              el(
                "button",
                {
                  type: "button",
                  className: "btn",
                  onClick: () => {
                    state.landingStep = "recover";
                    navigateTo("/");
                  },
                },
                "복구 코드 사용",
              ),
            ),
          ),
        ),
      ),
    );
    return;
  }

  const shell = el("div", { className: "app-shell room-workspace" });
  const room = currentRoom();
  const utility = roomUtility({ spaceKey });
  const faq = createMailboxFaq();
  const faqButtons = [faq.button("room-nav-item"), faq.button("room-nav-item")];
  const faqAnchor = document.createComment("안내");
  const workspace = state.ownerWorkspace;
  function updatePanelLayout() {
    const roomsOpen = workspace?.roomListOpen !== false;
    const membersOpen = Boolean(room && state.membersExpanded);
    const sidebarOpen = workspace?.sidebarOpen !== false || state.settingsOpen;
    shell.dataset.roomListFolded = String(!roomsOpen && !state.settingsOpen);
    shell.dataset.membersFolded = String(Boolean(room && !membersOpen && !state.settingsOpen));
    shell.dataset.sidebarFolded = String(!sidebarOpen);
    shell.querySelectorAll(".room-list-segment").forEach(node => { node.hidden = !roomsOpen && !state.settingsOpen; });
    roomListToggle.setAttribute("aria-expanded", String(roomsOpen || state.settingsOpen));
    roomListToggle.disabled = state.settingsOpen;
    roomListCount.textContent = String(state.rooms.filter(entry => !isRoomArchived(entry.room_id)).length);
    sidebarToggle.setAttribute("aria-expanded", String(sidebarOpen));
    sidebarToggle.setAttribute("aria-label", sidebarOpen ? "사이드바 접기" : "사이드바 펼치기");
    sidebarToggle.title = sidebarOpen ? "사이드바 접기" : "사이드바 펼치기";
    sideStrip.hidden = sidebarOpen;
    splitter.hidden = !(workspace && roomsOpen && membersOpen && !state.settingsOpen);
  }
  function setRoomListOpen(open) {
    if (!workspace) return;
    workspace.roomListOpen = open;
    saveOwnerLayout(workspace);
    updatePanelLayout();
  }
  // 사이드바를 통째로 접으면 좁은 띠만 남는다. 띠의 단추는 사이드바를 펴면서 해당 목록을 연다.
  function setSidebarOpen(open, focus) {
    if (!workspace) return;
    workspace.sidebarOpen = open;
    saveOwnerLayout(workspace);
    updatePanelLayout();
    (open ? focus ?? sidebarToggle : sideStrip.querySelector("button"))?.focus({ preventScroll: true });
  }
  const roomListCount = el("span", { className: "side-count" });
  const roomListToggle = el("button", {
    type: "button", id: "room-list-fold-toggle", className: "side-fold",
    "aria-controls": "rooms-list-box", hidden: !workspace,
    onClick: () => setRoomListOpen(!workspace.roomListOpen),
  }, icon("chevronDown", "icon-sm"), el("span", { className: "side-fold-label", text: "대화방" }), roomListCount);
  const sidebarToggle = el("button", {
    type: "button", id: "sidebar-fold-toggle", className: "icon-btn side-collapse desktop-only",
    "aria-controls": "rooms-sidebar", hidden: !workspace || state.settingsOpen,
    onClick: () => setSidebarOpen(workspace.sidebarOpen === false),
  }, icon("arrowLeft"));
  const sideStrip = el("div", { className: "side-strip desktop-only", hidden: true },
    el("button", { type: "button", className: "icon-btn", "aria-label": "사이드바 펼치기", title: "사이드바 펼치기",
      "aria-controls": "rooms-sidebar", "aria-expanded": "false", onClick: () => setSidebarOpen(true) }, icon("panel")),
    el("button", { type: "button", className: "icon-btn", "aria-label": "방 목록 펼치기", title: "방 목록",
      "aria-controls": "rooms-sidebar", "aria-expanded": "false",
      onClick: () => { if (workspace) workspace.roomListOpen = true; setSidebarOpen(true, roomListToggle); } }, icon("mail")),
    room ? el("button", { type: "button", className: "icon-btn", "aria-label": "참가자·초대 펼치기", title: "참가자·초대",
      "aria-controls": "rooms-sidebar", "aria-expanded": "false",
      onClick: () => {
        const details = shell.querySelector("#workspace-members");
        if (details) details.open = true;
        setSidebarOpen(true, details?.querySelector("summary"));
      } }, icon("users")) : null);
  const dashboardUsage = el("div", { className: "dashboard-usage" });
  const dashboardStatus = el("p", { className: "field-hint", role: "status" });
  const dashboard = el("section", { className: "settings-pane room-dashboard", hidden: !state.dashboardOpen,
    "aria-labelledby": "dashboard-heading" },
    el("header", { className: "pane-topbar" },
      el("div", { className: "chat-header-left" },
        el("button", { type: "button", className: "btn mobile-only", text: "‹ 대화로",
          onClick: () => showView("chat") }),
        el("h1", { id: "dashboard-heading", className: "pane-title", tabindex: "-1", text: "공간 현황판" }))),
    el("div", { className: "settings-scroll" },
      el("section", { className: "settings-card" },
        el("h2", { text: "우편함 사용량과 한도" }), dashboardUsage, dashboardStatus)));

  async function showView(view) {
    const showDashboard = view === "dashboard";
    if (state.settingsOpen) {
      state.settingsOpen = false;
      state.dashboardOpen = false;
      renderApp();
      if (showDashboard) {
        document.querySelector('[data-mailbox-view="dashboard"]')?.click();
      } else {
        document.getElementById("main-focus")?.focus({ preventScroll: true });
        if (state.currentRoomId) void pollCurrentRoom(false);
      }
      return;
    }
    if (state.dashboardOpen === showDashboard) {
      if (!showDashboard) thread?.close(true);
      return;
    }
    state.dashboardOpen = showDashboard;
    faq.close(false);
    thread?.close();
    if (showDashboard) dashboard.querySelector("header").after(faq.panel);
    else faqAnchor.after(faq.panel);
    chatPane.hidden = showDashboard;
    chatPane.id = showDashboard ? "" : "main-focus";
    dashboard.hidden = !showDashboard;
    dashboard.id = showDashboard ? "main-focus" : "";
    shell.querySelectorAll("[data-mailbox-view]").forEach((button) => {
      button.setAttribute("aria-current", button.dataset.mailboxView === view ? "page" : "false");
    });
    if (!showDashboard) {
      const target = state.dashboardFocus?.isConnected ? state.dashboardFocus : chatPane;
      target.focus({ preventScroll: true });
      syncDynamicConversationUI();
      if (state.currentRoomId) void pollCurrentRoom(false);
      return;
    }
    stopTimers();
    dashboard.querySelector("h1").focus({ preventScroll: true });
    dashboardStatus.textContent = "사용량을 불러오는 중…";
    try {
      const overview = await apiRequest("/api/me", { spaceKey });
      if (!dashboard.isConnected) return;
      state.meInfo = overview;
      state.meLoadError = "";
      const value = el("div", { className: "usage-stat-val",
        text: `${overview.usage.messages_today} / ${overview.limits.messages_per_day}` });
      dashboardUsage.replaceChildren(buildUsageGrid(overview, value));
      dashboardStatus.textContent = "";
    } catch (err) {
      if (!dashboard.isConnected) return;
      if (isAuthRefusal(err)) return handleDefinitiveAuthRefusal(err, false);
      dashboardStatus.textContent = errorMessage(err);
    }
  }

  const rail = buildRoomNavigation("workspace-rail desktop-only", showView, openSpaceSettings);
  rail.prepend(el("span", { className: "room-brand" }, icon("mail"), BRAND_NAME));
  rail.append(state.settingsOpen
    ? el("a", { className: "room-nav-item", href: "/help.html" }, icon("shield", "icon-sm"), "안내")
    : faqButtons[0]);
  shell.appendChild(rail);
  const roomsListBox = el("div", { id: "rooms-list-box", className: "rooms-list room-list-segment" });
  renderRoomListItems(roomsListBox);
  const shortcuts = el("div", { id: "assistant-shortcuts", className: "assistant-shortcuts", onClick: e => {
    const button = e.target.closest("button");
    if (!button) return;
    const opener = roomSidebarTrigger(button);
    if (state.dashboardOpen) void showView("chat");
    openAssistantPicker(opener, document.getElementById("composer-textarea"), button.dataset.assistant);
  } });
  renderAssistantShortcuts(shortcuts);
  const membersBox = el("div", { id: "desktop-members-box", className: "members-body" });
  renderDesktopMembersList(membersBox);
  const drawer = el("dialog", { id: "rooms-drawer", className: "rooms-drawer",
    "aria-labelledby": "rooms-heading",
    onCancel: (e) => { e.preventDefault(); closeRoomDrawer(drawer); },
    onClick: (e) => { if (e.target === drawer) closeRoomDrawer(drawer); },
  });
  installModalFocusTrap(drawer);

  const splitter = el("div", {
    className: "sidebar-splitter", role: "separator", tabindex: "0",
    "aria-label": "참가자 영역 높이", "aria-controls": "workspace-members", "aria-orientation": "horizontal",
    "aria-valuemin": 35, "aria-valuemax": 65,
  });
  let drag;
  function setShare(value) {
    const share = Math.max(35, Math.min(65, Math.round(value)));
    roomsPane.style.setProperty("--members-share", share + "%");
    splitter.setAttribute("aria-valuenow", String(share));
    splitter.setAttribute("aria-valuetext", share + "%");
    if (workspace) workspace.memberShare = share;
  }
  splitter.addEventListener("pointerdown", e => {
    if (e.button !== 0 || drag) return;
    splitter.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, y: e.clientY, share: workspace.memberShare };
  });
  splitter.addEventListener("pointermove", e => {
    if (drag?.id === e.pointerId) setShare(drag.share + 100 * (drag.y - e.clientY) / roomsPane.clientHeight);
  });
  splitter.addEventListener("lostpointercapture", () => {
    drag = null;
    saveOwnerLayout(workspace);
  });
  splitter.addEventListener("keydown", e => {
    const share = workspace.memberShare;
    const next = { ArrowUp: share + 5, ArrowDown: share - 5, Home: 35, End: 65 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setShare(next);
    saveOwnerLayout(workspace);
  });

  const memberCount = el("span", { className: "side-count" });
  const roomsPane = el(
    "aside",
    { id: "rooms-sidebar", className: "rooms-pane", "aria-label": "방 목록" },
    el(
      "div",
      { className: "pane-topbar" },
      el("div", { className: "chat-header-left" },
        el("button", { type: "button", className: "icon-btn drawer-close", "aria-label": "창 닫기",
          autofocus: true, onClick: () => closeRoomDrawer(drawer),
        }, icon("close")),
        el("span", { id: "rooms-heading", className: "pane-title", text: "내 작업 공간" })),
      el("div", { className: "chat-header-right" },
        state.ownerKeyVerified ? buildWhatsNewButton({ auto: !state.settingsOpen, className: "desktop-only" }) : null,
        buildChatSettingsButton(false, "설정 열기"),
        sidebarToggle),
    ),
    el("div", { className: "side-scroll" },
    el(
      "div",
      { className: "rooms-toolbar side-head" },
      el("h2", { className: "side-head-title" }, roomListToggle),
      // 방 목록을 받지 못했을 때는 새 방 단추를 숨긴다(방이 사라진 것처럼 보이지 않게).
      !state.rooms.length && state.roomsFailure ? null : el(
        "button",
        {
          type: "button",
          className: "btn btn-sm",
          onClick: (e) => triggerRoomCreate(roomSidebarTrigger(e.currentTarget)),
        },
        icon("plus", "icon-sm"),
        "새 방",
      ),
    ),
    roomsListBox,
    room && !state.settingsOpen ? assistantSection(shortcuts) : null,
    splitter,
    room && !state.settingsOpen ? el("details", {
      id: "workspace-members", className: "sidebar-members", open: state.membersExpanded,
      onToggle: (e) => {
        if (!e.currentTarget.isConnected) return;
        state.membersExpanded = e.currentTarget.open;
        if (workspace) {
          workspace.membersOpen = state.membersExpanded;
          saveOwnerLayout(workspace);
        }
        updatePanelLayout();
      },
    },
    el("summary", { className: "side-fold", "data-room-guide-anchor": "participants" },
      icon("chevronDown", "icon-sm"), el("span", { className: "side-fold-label", text: "참가자 · 초대" }), memberCount),
    el("div", { className: "members-toolbar" },
      el("button", { type: "button", className: "btn btn-nowrap", "data-room-guide-anchor": "add",
        onClick: (e) => triggerAddParticipant(roomSidebarTrigger(e.currentTarget)) },
        icon("plus", "icon-sm"), "참가자 넣기"),
      el("select", { className: "select", "aria-label": "참가자 역할 필터", onChange: (e) => {
        state.memberFilter = e.target.value;
        renderDesktopMembersList(membersBox);
      } }, ...PARTICIPANT_FILTERS.map(([value, text]) =>
        el("option", { value, text, selected: state.memberFilter === value }))),
    ),
    el("div", { className: "roster-options" },
      el("select", { className: "select", "aria-label": "비서 상태 필터", onChange: e => {
        state.statusFilter = e.target.value; renderDesktopMembersList(membersBox);
      } }, ...[["all", "모든 상태"], ...statusOptions].map(([value, text]) =>
        el("option", { value, text, selected: state.statusFilter === value }))),
      el("select", { className: "select", "aria-label": "참가자 정렬", onChange: e => {
        state.sortByStatus = e.target.value === "status"; renderDesktopMembersList(membersBox);
      } }, el("option", { value: "name", text: "가나다순" }),
        el("option", { value: "status", text: "상태순", selected: state.sortByStatus })),
      el("label", {}, el("input", { type: "checkbox", checked: state.compactMembers, onChange: e => {
        state.compactMembers = e.target.checked; renderDesktopMembersList(membersBox);
      } }), "한 줄 보기")),
    membersBox) : null,
    ),
    el("div", { className: "side-foot" },
      el("a", { className: "room-plaza", href: "https://arsen-ai.com/plaza",
        target: "_blank", rel: "noopener noreferrer", "aria-label": "광장 (새 창)" }, icon("home", "icon-sm"), "광장"),
      el("button", { type: "button", className: "side-foot-link",
        onClick: (e) => sheets.openSheet({
          title: "홈 화면 추가 안내",
          trigger: roomSidebarTrigger(e.currentTarget),
          buildBody: (body) => body.append(buildHomeInstallGuide()),
        }),
      }, icon("download", "icon-sm"), "홈 화면 추가")),
    sideStrip,
  );
  // 참가자 수는 목록이 다시 그려질 때마다 머리글에 맞춘다(취소된 자리는 세지 않는다).
  const countMembers = () => {
    const count = room ? currentParticipants().filter(p => !p.revoked).length : 0;
    memberCount.textContent = room ? String(count) : "";
    const section = membersBox.closest(".sidebar-members");
    if (section) section.dataset.few = String(count < 8 && state.memberFilter === "all" && state.statusFilter === "all");
  };
  countMembers();
  new MutationObserver(countMembers).observe(membersBox, { childList: true });

  setShare(workspace?.memberShare ?? 50);
  shell.append(roomsPane, drawer);
  updatePanelLayout();

  if (state.settingsOpen) {
    shell.append(buildSettingsPane(), utility);
    appRoot.appendChild(shell);
    return;
  }

  // 2) 중앙 방 대화 (화면 5)
  const statusSlot = el("div", { id: "chat-status-slot", className: "status-slot" });
  renderStatusSlot(statusSlot);

  const msgScrollBox = el("div", {
    id: "messages-scroll-box",
    className: "messages-scroll",
    role: "log",
    tabindex: "0",
    "aria-live": "polite",
    "aria-label": "방 대화 목록",
  });
  thread = threadPane(msgScrollBox, threadReply, formatTime, endThreadReply);
  renderMessagesTimeline(msgScrollBox);
  observeHistoryScroll(msgScrollBox);
  const roomSummary = el("span", { id: "room-summary", className: "title-sub" });
  renderRoomSummary(roomSummary);
  const drawerToggle = el("button", { id: "rooms-drawer-toggle", type: "button", className: "icon-btn mobile-only",
    "aria-label": "방 목록으로", "aria-controls": "rooms-drawer", "aria-expanded": "false",
    onClick: () => {
      drawer.append(roomsPane, utility);
      drawer.showModal();
      drawerToggle.setAttribute("aria-expanded", "true");
      drawer.querySelector(".drawer-close").focus();
    },
  }, "‹ 목록");

  const spaceView = room && roomSpaceEntry(room.room_id, false);
  const tools = room ? roomTools(
    el("button", { type: "button", className: "btn btn-primary btn-sm btn-nowrap",
      onClick: (e) => triggerAddParticipant(e.currentTarget) }, icon("plus", "icon-sm"), "초대"),
    workspace ? el("button", { type: "button", className: "btn btn-sm btn-nowrap", id: "archive-active-room",
      "aria-label": "이 방 닫기 · 보관", title: "보관한 방에서 다시 열 수 있어요.",
      onClick: () => setRoomArchived(room.room_id, true),
    }, icon("panel", "icon-sm"), "방 닫기") : null,
    el(
      "button",
      {
        type: "button",
        className: "btn mobile-only",
        "aria-label": "참가자 시트 열기",
        "data-room-guide-anchor": "participants",
        onClick: async (e) => {
          const trigger = e.currentTarget;
          const generation = state.roomGen;
          try {
            const { participants } = await apiRequest(`/api/rooms/${encodeURIComponent(room.room_id)}/participants`, {
              spaceKey: getSpaceKey(),
            });
            if (generation === state.roomGen && Array.isArray(participants)) {
              storeRoster(room.room_id, participants);
              await loadRosterAvatars(room.room_id, participants, getSpaceKey());
            }
          } catch (err) {
            if (generation === state.roomGen && isAuthRefusal(err)) {
              handleDefinitiveAuthRefusal(err, false);
              return;
            }
          }
          if (generation !== state.roomGen || !trigger.isConnected) return;
          openMobileMembersSheet(sheets, {
            roomName: room.name,
            participants: currentParticipants().map(profileWithAvatar),
            trigger,
            onPickParticipant: (p, trig) => triggerParticipantDetail(p, trig),
            onOpenAdd: (trig) => triggerAddParticipant(trig),
          });
        },
      },
      icon("users", "icon-sm"),
      el("span", { className: "btn-label", text: "참가자" }),
    ),
    el(
      "button",
      {
        type: "button",
        className: "btn",
        "aria-label": "방 설정 · 비서 자동 답변, 이름 변경, 대화 비우기, 방 삭제",
        title: "방 설정",
        onClick: async (e) => {
          const trigger = e.currentTarget;
          const generation = state.roomGen;
          // F43: 방 설정을 열 때 참가자 목록을 한 번 다시 불러온다(주기 호출 없음).
          // 새로 들어온 손님이 새로고침 없이 승인자 목록에 보이게 한다.
          try {
            const { participants } = await apiRequest(`/api/rooms/${encodeURIComponent(room.room_id)}/participants`, {
              spaceKey: getSpaceKey(),
            });
            if (generation === state.roomGen && Array.isArray(participants)) {
              storeRoster(room.room_id, participants);
            }
          } catch (err) {
            if (generation === state.roomGen && isAuthRefusal(err)) {
              handleDefinitiveAuthRefusal(err, false);
              return;
            }
          }
          if (generation !== state.roomGen || !trigger.isConnected) return;
          openRoomManageSheet(sheets, {
            room: currentRoom() ?? room,
            participants: currentParticipants(),
            approverId: state.roomApprover?.room === (currentRoom() ?? room).room_id ? state.roomApprover.id : null,
            onSetApprover: async approver => {
              const roomAtOpen = currentRoom() ?? room;
              const result = await apiRequest(`/api/rooms/${encodeURIComponent(roomAtOpen.room_id)}/approver`, {
                method: "PATCH", spaceKey: getSpaceKey(), body: { approver_participant_id: approver },
              });
              state.roomApprover = { room: roomAtOpen.room_id, id: result.approver_participant_id };
              return result;
            },
            onSetConversation: async payload => {
              const roomAtOpen = currentRoom() ?? room;
              const generation = state.sessionGen;
              const result = await apiRequest(`/api/rooms/${encodeURIComponent(roomAtOpen.room_id)}/conversation`, {
                method: "PATCH", spaceKey: getSpaceKey(), body: payload,
              });
              if (generation === state.sessionGen) {
                roomAtOpen.conversation = result;
                roomAtOpen.assistant_auto_reply = result.mode === "ambient";
                roomPreviewVersion++;
              }
              return result;
            },
            trigger,
            onSetAssistantAutoReply: async (rid, requested) => {
              const generation = state.sessionGen;
              const spaceKey = getSpaceKey();
              const store = (enabled) => {
                if (generation !== state.sessionGen || typeof enabled !== "boolean") return;
                const current = state.rooms.find((entry) => entry.room_id === rid);
                if (current) {
                  current.assistant_auto_reply = enabled;
                  roomPreviewVersion++;
                }
              };
              try {
                const data = await apiRequest(`/api/rooms/${encodeURIComponent(rid)}`, {
                  method: "PATCH", spaceKey, body: { assistant_auto_reply: requested },
                });
                if (data.assistant_auto_reply !== requested) throw new Error("unconfirmed setting");
                store(data.assistant_auto_reply);
                return { enabled: data.assistant_auto_reply };
              } catch (error) {
                let enabled;
                if (generation === state.sessionGen) {
                  try {
                    const { rooms } = await apiRequest("/api/rooms", { spaceKey });
                    enabled = rooms.find((entry) => entry.room_id === rid)?.assistant_auto_reply;
                    store(enabled);
                  } catch { /* keep the last confirmed selection if the room cannot be read */ }
                }
                return { enabled, error };
              }
            },
            onRenameRoom: async (rid, nextName) => {
              const generation = state.sessionGen;
              await apiRequest(`/api/rooms/${encodeURIComponent(rid)}`, {
                method: "PATCH",
                spaceKey: getSpaceKey(),
                body: { name: nextName },
              });
              if (generation === state.sessionGen) await loadSpaceBootstrap();
            },
            onClearBoundary: async (rid) => {
              if (clearBoundaries.has(rid)) return clearBoundaries.get(rid);
              const session = state.sessionGen, view = state.roomGen;
              try {
                const { until_id } = await apiRequest(`/api/rooms/${encodeURIComponent(rid)}/messages/clear-boundary`, { spaceKey: getSpaceKey() });
                return until_id;
              } catch (err) {
                if (session === state.sessionGen && view === state.roomGen && isAuthRefusal(err)) handleDefinitiveAuthRefusal(err);
                throw err;
              }
            },
            onClearRoom: async (rid, until_id, progress) => {
              if (state.route !== "app" || state.currentRoomId !== rid || clearingView === state.roomGen)
                throw new Error("room changed");
              stopTimers();
              invalidateDeletedHistory();
              const session = state.sessionGen, view = state.roomGen;
              const valid = () => session === state.sessionGen && view === state.roomGen && state.route === "app" && !state.settingsOpen && state.currentRoomId === rid;
              clearingView = view;
              clearBoundaries.set(rid, until_id);
              const path = `/api/rooms/${encodeURIComponent(rid)}/messages`;
              const spaceKey = getSpaceKey();
              let count = 0;
              try {
                for (;;) {
                  if (!valid()) throw new Error("room changed");
                  const result = await apiRequest(path, { spaceKey, method: "DELETE", body: { until_id, confirm: "대화 비우기" } });
                  if (!valid() || typeof result.more !== "boolean") throw new Error("room changed");
                  count += result.deleted;
                  if (!result.more) {
                    clearBoundaries.delete(rid);
                    progress(`비우기 완료 · 이번 실행에서 ${count}건 삭제했습니다.`);
                    return;
                  }
                  progress(`비우는 중 · 이번 실행에서 ${count}건 삭제했습니다.`);
                }
              } catch (err) {
                if (valid() && isAuthRefusal(err)) handleDefinitiveAuthRefusal(err);
                throw err;
              } finally {
                if (clearingView === view) clearingView = null;
                if (valid()) await pollCurrentRoom(true, true);
              }
            },
            onDeleteRoom: async (rid) => {
              const generation = state.sessionGen;
              bumpRoomGen();
              const result = await apiRequest(`/api/rooms/${encodeURIComponent(rid)}`, {
                method: "DELETE",
                spaceKey: getSpaceKey(),
              });
              if (generation !== state.sessionGen) return;
              state.participantsByRoom.delete(rid);
              resetRoomView("");
              window.history.replaceState(null, "", "/app");
              await loadSpaceBootstrap();
              if (result.cleanup_pending && generation === state.sessionGen) {
                state.statusBanner = { kind: "accent", text: "방을 닫았습니다. 기록과 이미지는 정기 작업에서 나누어 지웁니다." };
                renderApp();
              }
            },
          });
        },
      },
      icon("edit", "icon-sm"), "방 설정",
    ),
    roomConversationButton(false),
    scopedFeedback({ spaceKey }),
    // 데스크톱에서는 좌측 상단의 같은 버튼이 있으므로 모바일에서만 둔다.
    state.ownerKeyVerified ? buildWhatsNewButton({ className: "mobile-only" }) : null,
    buildChatSettingsButton(false, "채팅 설정", "mobile-only"),
  ) : roomTools(scopedFeedback({ spaceKey }));
  thread.container.append(tools.panel);
  // 개편 3차(F15): 휴대폰에서는 메뉴 한 곳에 공간 보기(맨 위)·방 도구 항목·설정·안내를 순서대로 모은다.
  // PC에서는 공간 보기와 방 도구가 위쪽 줄에 펼쳐진 지금 모습을 유지한다(자리 옮기기는 아래 placeHeaderActions).
  const bottom = buildRoomNavigation("workspace-bottom", showView, openSpaceSettings);
  bottom.id = "workspace-menu-panel";
  bottom.hidden = true;
  const menuSpaceSlot = el("div", { className: "menu-space-slot" });
  const menuToolsSlot = el("div", { className: "menu-tools-slot" });
  bottom.append(faqButtons[1]);
  // 메뉴 순서: 공간 보기 → 방 도구 항목 → 설정 → 안내 → 대화 → 이름표
  const chatNavBtn = bottom.querySelector('[data-mailbox-view="chat"]');
  bottom.prepend(menuSpaceSlot, menuToolsSlot);
  if (room) bottom.prepend(el("span", { className: "menu-room-name", text: room.name }));
  if (chatNavBtn) bottom.append(chatNavBtn);
  bottom.append(el("span", { className: "room-brand" }, icon("mail"), BRAND_NAME));
  const menuToggle = el("button", { type: "button", className: "btn workspace-menu-toggle mobile-only",
    "aria-label": "전체 메뉴", "aria-haspopup": "true", "aria-expanded": "false",
    "aria-controls": "workspace-menu-panel",
    onClick: () => {
      bottom.hidden = !bottom.hidden;
      menuToggle.setAttribute("aria-expanded", String(!bottom.hidden));
      if (!bottom.hidden) bottom.querySelector("button")?.focus({ preventScroll: true });
    },
  }, icon("menu", "icon-sm"), "메뉴");
  bottom.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      bottom.hidden = true;
      menuToggle.setAttribute("aria-expanded", "false");
      menuToggle.focus({ preventScroll: true });
    }
  });
  bottom.addEventListener("click", (event) => {
    if (event.target.closest("button, a")) {
      bottom.hidden = true;
      menuToggle.setAttribute("aria-expanded", "false");
    }
  });
  const workspaceMenu = el("div", { className: "workspace-menu" }, menuToggle, bottom);
  const headerRight = el(
    "div",
    { className: "chat-header-right" },
    workspaceMenu,
    room ? spaceView.entry : null,
    room ? tools.toggle : null,
  );
  // 화면 크기에 따라 공간 보기·방 도구 자리를 옮긴다. 열린 공간(entry가 대화 위에 펼쳐진 상태)은 건드리지 않는다.
  function placeHeaderActions() {
    if (!headerRight.isConnected) return;
    if (compactRoomLayout.matches) {
      if (room && !openOffice) menuSpaceSlot.append(spaceView.entry);
      if (room) { menuToolsSlot.append(tools.panel); tools.panel.hidden = false; }
    } else {
      bottom.hidden = true;
      menuToggle.setAttribute("aria-expanded", "false");
      if (room && !openOffice) headerRight.append(spaceView.entry);
      if (room) {
        thread.container.append(tools.panel);
        tools.panel.hidden = true;
        tools.toggle.setAttribute("aria-expanded", "false");
        headerRight.append(tools.toggle);
      }
    }
  }
  placeHeaderActionsCurrent = placeHeaderActions;
  const chatPane = el(
    "main",
    { id: state.dashboardOpen ? "" : "main-focus", tabindex: "-1", className: "chat-pane", hidden: state.dashboardOpen,
      onFocusIn: (e) => { if (!faq.panel.contains(e.target)) state.dashboardFocus = e.target; } },
    el(
      "header",
      { className: "pane-topbar" },
      el(
        "div",
        { className: "chat-header-left" },
        drawerToggle,
        el("div", { className: "title-stack" },
          el("h1", { id: "owner-room-heading", className: "pane-title", title: room ? room.name : "대화", text: room ? room.name : "대화" }),
          roomSummary),
      ),
      headerRight,
    ),
    buildTrustStrip(Boolean(room?.conversation?.context_isolation)),
    statusSlot,
    spaceView?.mount,
    faqAnchor, faq.panel,
    room ? el("section", { id: "chat-pin-slot", "aria-label": "방 공지" }) : null,
    thread.container,
    room ? buildComposer({ isGuest: false }) : null,
  );
  shell.append(chatPane, dashboard, utility);
  if (state.dashboardOpen) dashboard.querySelector("header").after(faq.panel);

  appRoot.appendChild(shell);
  placeHeaderActions();
  syncLongRoomTitle();
  renderChatPin();
  syncReplyBar();
  const restoredInput = document.getElementById("composer-textarea");
  if (restoredInput?.value) restoredInput.dispatchEvent(new Event("input", { bubbles: true }));
}

/* =========================================================================
   화면 9: 초대받은 사람 화면 (/r/{room}/#k=)
   ========================================================================= */
function renderGuestRoomApp() {
  clearNode(appRoot);
  const roomId = state.guestRoomId;
  const pKey = getRoomKey(roomId);

  if (!pKey) {
    const input = el("input", {
      id: "guest-key-input",
      className: "input",
      type: "password",
      autocomplete: "off",
    autocapitalize: "none",
    autocorrect: "off",
    spellcheck: "false",
      placeholder: "초대 링크(#k=amk_...) 또는 참가자 열쇠 입력",
    });
    const rememberBox = el("input", { type: "checkbox" });
    const errLine = el("p", { className: "composer-feedback", role: "alert", hidden: !state.statusBanner });
    if (state.statusBanner) errLine.textContent = state.statusBanner.text;

    appRoot.appendChild(
      el(
        "div",
        { className: "public-page" },
        el(
          "header",
          { className: "public-header" },
          el("a", { className: "brand-lockup", href: "/" }, el("span", { className: "brand-mark-box" }, icon("mail")), el("span", { text: BRAND_NAME })),
          el("div", { className: "action-row" }, buildHeaderThemeSwitch("테마"), feedbackLink(true)),
        ),
        el(
          "main",
          { id: "main-focus", tabindex: "-1" },
          el(
            "form",
            {
              className: "flow-card",
              onSubmit: (e) => {
                e.preventDefault();
                if (isAllUppercaseKeyInput(input.value)) {
                  input.value = "";
                  errLine.textContent = "열쇠가 모두 대문자로 바뀌어 있습니다. 원래 열쇠를 다시 복사해 붙여 넣어 주세요.";
                  errLine.hidden = false;
                  return;
                }
                const parsed = parsePastedKeyInput(input.value);
                input.value = "";
                if (!parsed || parsed.type !== "participant") {
                  errLine.textContent = "초대받은 전체 링크(#k=amk_...)를 붙여 넣어 주세요. 앞머리(ams_/amk_) 뒤 글자는 대소문자를 구분하니, 그대로 붙여 넣었는지 확인해 주세요.";
                  errLine.hidden = false;
                  return;
                }
                setRoomKey(roomId, parsed.key, rememberBox.checked);
                state.statusBanner = null;
                renderGuestRoomApp();
                pollCurrentRoom(true);
              },
            },
            el("h1", { text: "초대 열쇠 링크가 필요해요" }),
            el("p", {
              className: "field-hint",
              text: "복사해 둔 내 링크를 붙여 넣으면 이 방 대화가 다시 열립니다. 링크가 없으면 방장에게 새 링크를 요청해 주세요. 초대 링크로 다시 들어갈 때 같은 이름은 이미 쓰고 있어 다시 쓸 수 없습니다.",
            }),
            errLine,
            el(
              "div",
              { className: "field" },
              el("label", { className: "field-label", for: "guest-key-input", text: "초대 링크" }),
              input,
            ),
            el("label", { className: "check-row" }, rememberBox, el("span", { text: "이 기기에 이 방 열쇠 기억하기" })),
            el("button", { type: "submit", className: "btn btn-primary btn-block" }, "방 들어가기"),
          ),
        ),
      ),
    );
    return;
  }

  const faq = createMailboxFaq();
  // 접을 수 있는 상단 열쇠 주의 안내 (3.2 #9 정본 문구)
  const keyNoticeBar = state.guestNoticeCollapsed
    ? el(
        "div",
        { className: "trust-strip" },
        el("span", { text: "열쇠 보안 안내 접힘" }),
        el(
          "button",
          {
            type: "button",
            className: "mini-action-btn",
            onClick: () => {
              state.guestNoticeCollapsed = false;
              renderGuestRoomApp();
            },
          },
          icon("chevronDown", "icon-sm"),
          "안내 펼치기",
        ),
      )
    : el(
        "div",
        { className: "guest-key-notice" },
        el("span", { text: "이 링크가 열쇠예요. 다른 사람에게 보내지 마세요" }),
        el(
          "button",
          {
            type: "button",
            className: "mini-action-btn",
            onClick: () => {
              state.guestNoticeCollapsed = true;
              renderGuestRoomApp();
            },
          },
          icon("chevronUp", "icon-sm"),
          "접기",
        ),
      );

  const rememberGuest = el("input", {
    type: "checkbox",
    checked: isRoomRemembered(roomId),
    "aria-label": "이 기기 기억",
  });
  rememberGuest.addEventListener("change", () => {
    setRoomRemember(roomId, rememberGuest.checked);
  });

  const statusSlot = el("div", { id: "chat-status-slot", className: "status-slot" });
  renderStatusSlot(statusSlot);

  const roomSummary = el("span", { id: "room-summary", className: "title-sub" });
  renderRoomSummary(roomSummary);
  const msgScrollBox = el("div", {
    id: "messages-scroll-box",
    className: "messages-scroll",
    role: "log",
    tabindex: "0",
    "aria-live": "polite",
    "aria-label": "초대된 방 대화",
  });
  thread = threadPane(msgScrollBox, threadReply, formatTime, endThreadReply);
  renderMessagesTimeline(msgScrollBox);
  observeHistoryScroll(msgScrollBox);

  const spaceView = roomSpaceEntry(roomId, true);
  const tools = roomTools(
    roomConversationButton(true),
    state.guestMeta.roomName ? buildWhatsNewButton() : el("span", { id: "guest-whats-new-slot", hidden: true }),
    buildChatSettingsButton(true, "채팅 설정", "guest-chat-settings"),
    scopedFeedback({ participantKey: pKey, feedbackRoom: roomId }),
    el(
      "label",
      { className: "check-row" },
      rememberGuest,
      el("span", { text: "기기 기억" }),
    ),
    faq.button(),
  );
  thread.container.append(tools.panel);
  // 개편 3차(F15): 초대받은 화면도 휴대폰에서는 방 이름과 메뉴 단추 하나만 위쪽에 둔다.
  const menuSpaceSlot = el("div", { className: "menu-space-slot" });
  const menuToolsSlot = el("div", { className: "menu-tools-slot" });
  const bottom = el("nav", { id: "workspace-menu-panel", className: "workspace-bottom", "aria-label": "방 메뉴", hidden: true },
    el("span", { className: "menu-room-name", text: state.guestMeta.roomName || "초대받은 방" }),
    menuSpaceSlot, menuToolsSlot,
    el("span", { className: "room-brand" }, icon("mail"), BRAND_NAME));
  const menuToggle = el("button", { type: "button", className: "btn workspace-menu-toggle mobile-only",
    "aria-label": "전체 메뉴", "aria-haspopup": "true", "aria-expanded": "false",
    "aria-controls": "workspace-menu-panel",
    onClick: () => {
      bottom.hidden = !bottom.hidden;
      menuToggle.setAttribute("aria-expanded", String(!bottom.hidden));
      if (!bottom.hidden) bottom.querySelector("button")?.focus({ preventScroll: true });
    },
  }, icon("menu", "icon-sm"), "메뉴");
  bottom.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      bottom.hidden = true;
      menuToggle.setAttribute("aria-expanded", "false");
      menuToggle.focus({ preventScroll: true });
    }
  });
  bottom.addEventListener("click", (event) => {
    if (event.target.closest("button, a")) {
      bottom.hidden = true;
      menuToggle.setAttribute("aria-expanded", "false");
    }
  });
  const workspaceMenu = el("div", { className: "workspace-menu" }, menuToggle, bottom);
  const participantsBtn = el("button", { type: "button", className: "icon-btn guest-participants-btn", "aria-label": "참가자 시트 열기",
    onClick: async (e) => {
      const trigger = e.currentTarget;
      const view = state.roomGen;
      await loadRosterAvatars(roomId, currentParticipants(), null, pKey);
      if (view !== state.roomGen || !trigger.isConnected) return;
      openMobileMembersSheet(sheets, {
        roomName: state.guestMeta.roomName || "초대받은 방",
        participants: currentParticipants().map(profileWithAvatar),
        trigger,
      });
    },
  }, icon("users"), el("span", { className: "btn-label", text: "참가자" }));
  const headerRight = el("div", { className: "chat-header-right" },
    workspaceMenu, spaceView.entry, participantsBtn, tools.toggle);
  function placeHeaderActions() {
    if (!headerRight.isConnected) return;
    if (compactRoomLayout.matches) {
      if (!openOffice) menuSpaceSlot.append(spaceView.entry);
      menuToolsSlot.append(participantsBtn, tools.panel);
      tools.panel.hidden = false;
    } else {
      bottom.hidden = true;
      menuToggle.setAttribute("aria-expanded", "false");
      if (!openOffice) headerRight.append(spaceView.entry);
      headerRight.append(participantsBtn);
      thread.container.append(tools.panel);
      tools.panel.hidden = true;
      tools.toggle.setAttribute("aria-expanded", "false");
      headerRight.append(tools.toggle);
    }
  }
  placeHeaderActionsCurrent = placeHeaderActions;
  const shell = el(
    "div",
    { className: "guest-shell" },
    keyNoticeBar,
    el(
      "header",
      { className: "pane-topbar" },
      el(
        "div",
        { className: "chat-header-left" },
        el(
          "div",
          { className: "title-stack" },
          el("h1", {
            id: "guest-room-heading",
            className: "pane-title",
            title: state.guestMeta.roomName || "초대받은 방",
            text: state.guestMeta.roomName || "초대받은 방",
          }),
          roomSummary,
        ),
      ),
      headerRight,
    ),
    buildTrustStrip(Boolean(state.guestMeta.conversation?.context_isolation)),
    statusSlot,
    el("main", { id: "main-focus", tabindex: "-1", className: "chat-pane" }, spaceView.mount, faq.panel,
      el("section", { id: "chat-pin-slot", "aria-label": "방 공지" }), thread.container),
    buildComposer({ isGuest: true }),
    roomUtility({ participantKey: pKey, feedbackRoom: roomId }),
  );

  appRoot.appendChild(shell);
  placeHeaderActions();
  syncLongRoomTitle();
  renderChatPin();
  syncReplyBar();
}

function renderApp() {
  thread?.close();
  thread = null;
  roomGuide.dismiss();
  chatActions.close();
  conversationTools?.close();
  conversationTools = null;
  alerts.update();
  closeSyncedRooms?.();
  closeSyncedRooms = null;
  if (state.route === "synced") {
    closeSyncedRooms = renderSyncedRooms(appRoot,navigateTo);
    return;
  }
  openOffice?.close();
  if (sharedInvite) {
    const invite = sharedInvite;
    mountRoomInviteJoin(appRoot, {
      ...invite, createTurnstileControl,
      onCancel: () => { state.landingStep = "home"; navigateTo("/"); },
      onJoin: (key, remember) => {
        if (sharedInvite !== invite) return;
        disposeTurnstile?.();
        sharedInvite = null;
        resetSessionView();
        setRoomKey(invite.roomId, key, Boolean(remember));
        bootCurrentRoute();
        document.getElementById("main-focus")?.focus();
      },
    });
    return;
  }
  if (entryCandidate) {
    const entry = entryCandidate;
    mountEntryGate(appRoot, {
      entry, sheets,
      onCreate: () => {
        state.landingStep = "create";
        navigateTo("/");
      },
      onCancel: () => {
        state.landingStep = "home";
        navigateTo("/");
      },
      onConfirm: () => {
        if (entryCandidate !== entry) return;
        entryCandidate = null;
        resetSessionView();
        if (entry.type === "participant") setRoomKey(entry.roomId, entry.key, false);
        else setSpaceKey(entry.key, false);
        bootCurrentRoute();
      },
    });
    return;
  }
  const focusedImage = appRoot.contains(document.activeElement) ? document.activeElement.dataset.imageId : null;
  if (state.route === "feedback") {
    disposeTurnstile?.();

    renderFeedback(appRoot, {
      createTurnstileControl,
    });
  } else if (state.route === "landing") {
    renderLandingPage();
  } else if (state.route === "guest") {
    renderGuestRoomApp();
  } else {
    renderOwnerApp();
  }
  if (document.activeElement === document.body) imageViewer.restoreFocus(focusedImage, appRoot);
}

function bootCurrentRoute() {
  document.title = BRAND_NAME;
  stopTimers();
  state.ownerKeyVerified = false;
  renderApp();
  if (entryCandidate || sharedInvite) return;
  if (state.route === "app" && getSpaceKey()) {
    loadSpaceBootstrap();
  } else if (state.route === "guest" && getRoomKey(state.guestRoomId)) {
    pollCurrentRoom(true);
  }
}

resolveRouteAndConsumeKey();
bootCurrentRoute();
