# 우편함 화면 브랜딩·색상 변경 안내 (`BRANDING.md`)

복제해 운영할 때 서비스 이름, 강조색, 로고를 바꿀 때 수정할 파일 목록입니다.

---

## 1. 한 곳만 바꾸면 화면 전체가 바뀌는 정본

### 이름 (`BRAND_NAME`)
- **`public/js/constants.js`**: `BRAND_NAME` 상수
  - 메인 SPA(`app-room-519.js` — 헤더, 모바일 메뉴, 설치 안내, 복구 코드 안내, `document.title`)와 계정 화면(`account.js`)이 모두 이 상수를 참조합니다.
  - 서버 측 정합이 필요할 때는 `src/brand.ts`도 함께 맞춥니다.

### 강조색 · 배경 · 글자 색 (CSS 토큰)
- **`public/css/tokens.css`**:
  - 대표 강조색: `--accent`, `--accent-hover`, `--accent-soft`, `--accent-ink` (밝게 / 종이 `[data-paper]` / 어둡게 `[data-theme="dark"]` 및 `@media (prefers-color-scheme: dark)` 각각)
  - 기본 배경·표면·선·글자: `--bg`, `--surface`, `--surface-subtle`, `--line`, `--line-strong`, `--text`, `--muted`
  - 방 작업공간 보조 색: `public/css/ui-polish-543.css` 안 `.room-workspace`의 `--room-paper`, `--room-ink`, `--room-line`, `--room-soft`, `--room-tint`
  - `chat-skins.css` 기본(아르센 서재) 스킨, `eunho-fx-page.css`, `rooms-pane` 강조색, `theme.js`의 `meta[name="theme-color"]` 동기화는 모두 `tokens.css`의 `--accent`를 참조합니다.

- **`public/css/look.css`**: 우편함 화면의 테마 가·나·다가 쓰는 색, 모서리, 글씨 굵기입니다. 테마마다 밝게와 어둡게가 따로 있으니 함께 고치세요. 기준은 [DESIGN.md](DESIGN.md)에 있습니다.

### 화면 내 기본 로고 마크
- **`public/js/dom.js`**: `icon("mail")` SVG 정의

---

## 2. 정적 파일이라 함께 직접 바꿔야 하는 목록

브라우저가 JS 모듈/CSS 변수를 읽기 전이나 홈 화면 아이콘·문서 HTML에서 직접 읽는 정적 파일들입니다.

### 이름(제목·설명)이 적힌 정적 파일
- `public/index.html` (`<title>`)
- `public/manifest.webmanifest` (`name`, `short_name`, `description`)
- `public/help.html` (`<title>`, 헤더 이름, 소개 문단)
- `public/community.html` (`<title>`, 메타 태그, 예시 창 제목)
- `public/community-guide.html` (`<title>`, 메타 태그, 본문 안내)
- `public/app/store-apply.html` (`<title>`)
- `public/store/index.html` (`<title>`)
- `public/store/collection.html` (`<title>`, 상단 링크 이름)
- `public/js/community.js` (이슈 템플릿 문자열 안 이름)

### 색(`theme-color`)·아이콘 그림이 고정된 정적 파일
- `public/index.html` (`<meta name="theme-color">`)
- `public/help.html` (`<meta name="theme-color">`)
- `public/manifest.webmanifest` (`background_color`, `theme_color`)
- `public/icons/icon.svg` (벡터 아이콘 배경·그림)
- `public/icons/icon-192.png`, `icon-512.png`, `apple-touch-icon.png` (래스터 아이콘)
