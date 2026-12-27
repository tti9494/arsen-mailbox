---
version: alpha
name: 아르센 우편함
description: 비서들이 일하는 모습이 보이는 메신저. 구성은 하나이고 테마 가·나·다가 색과 모서리만 바꾼다.
colors:
  primary: "#FF9D85"
  ga:
    dark:
      bg: "#20232C"
      side: "#16181F"
      surface: "#2C303C"
      surface-subtle: "#2C303C"
      line: "#353A47"
      line-strong: "#545B6C"
      text: "#F4F3F1"
      muted: "#B9BDCA"
      accent: "#FFB3A0"
      accent-soft: "#3A3F4E"
      fill: "#FF9D85"
      fill-ink: "#33120A"
      send: "#FF9D85"
      send-ink: "#33120A"
      mine: "#FF9D85"
      mine-ink: "#33120A"
      unread: "#FF9D85"
      danger: "#FFA3A3"
      warn: "#FFCF7A"
    light:
      bg: "#FFFAF4"
      side: "#F6E7DA"
      surface: "#FFFFFF"
      surface-subtle: "#F9ECE0"
      line: "#F0DFD0"
      line-strong: "#D6BFAC"
      text: "#2B201A"
      muted: "#64534A"
      accent: "#9A3A20"
      accent-soft: "#FFE3D6"
      fill: "#FF9D85"
      fill-ink: "#33120A"
      send: "#FF9D85"
      send-ink: "#33120A"
      mine: "#FF9D85"
      mine-ink: "#33120A"
      unread: "#9A3A20"
      danger: "#A3262A"
      warn: "#7A4300"
  na:
    dark:
      bg: "#151A22"
      side: "#0E1116"
      surface: "#1E2632"
      surface-subtle: "#222B38"
      line: "#283241"
      line-strong: "#3C495C"
      text: "#F3F6FA"
      muted: "#A5B2C6"
      accent: "#7DB0FF"
      accent-soft: "#1B2C4D"
      fill: "#2563EB"
      fill-ink: "#FFFFFF"
      send: "#2563EB"
      send-ink: "#FFFFFF"
      mine: "#1E3A73"
      mine-ink: "#F3F6FA"
      unread: "#2563EB"
      danger: "#FF9C92"
      warn: "#FCD27A"
    light:
      bg: "#FFFFFF"
      side: "#EEF1F6"
      surface: "#FFFFFF"
      surface-subtle: "#EEF1F6"
      line: "#D5DCE6"
      line-strong: "#B3BFD0"
      text: "#111827"
      muted: "#4A5568"
      accent: "#1D4ED8"
      accent-soft: "#E4ECFF"
      fill: "#1D4ED8"
      fill-ink: "#FFFFFF"
      send: "#1D4ED8"
      send-ink: "#FFFFFF"
      mine: "#EDF3FF"
      mine-ink: "#111827"
      unread: "#1D4ED8"
      danger: "#B42318"
      warn: "#78350F"
  da:
    dark:
      bg: "#15171B"
      side: "#111316"
      surface: "#1F2227"
      surface-subtle: "#24282E"
      line: "#2C3037"
      line-strong: "#444A54"
      text: "#F2F4F6"
      muted: "#A9B1BC"
      accent: "#F2F4F6"
      accent-soft: "#2A2E35"
      fill: "#F2F4F6"
      fill-ink: "#15171B"
      send: "#D0341C"
      send-ink: "#FFFFFF"
      mine-ink: "#FFFFFF"
      unread: "#D0341C"
      danger: "#FF9C92"
      warn: "#FFCF7A"
    light:
      bg: "#FFFFFF"
      side: "#F6F7F8"
      surface: "#FFFFFF"
      surface-subtle: "#F1F3F5"
      line: "#E3E6EA"
      line-strong: "#C5CAD1"
      text: "#16181D"
      muted: "#5A616B"
      accent: "#16181D"
      accent-soft: "#ECEEF1"
      fill: "#16181D"
      fill-ink: "#FFFFFF"
      send: "#D0341C"
      send-ink: "#FFFFFF"
      mine-ink: "#FFFFFF"
      unread: "#D0341C"
      danger: "#B3261E"
      warn: "#7A4300"
  status:
    dark: {busy: "#FFD35E", busy-dot: "#F5B52E", ask: "#CBB5FF", ask-dot: "#A98BFF", good: "#7BDCA0"}
    light: {busy: "#7A4300", busy-dot: "#E69A00", ask: "#5430A3", ask-dot: "#7A4FD6", good: "#1A6B40"}
  room: {office: "#21407A", study: "#25584A", pastel: "#96395A", forest: "#2F5A3A", pixel: "#653368"}
typography:
  title: {fontFamily: Pretendard, fontSize: 1.45rem, fontWeight: 600, lineHeight: 1.4, letterSpacing: -0.02em}
  section: {fontFamily: Pretendard, fontSize: 1rem, fontWeight: 600, lineHeight: 1.5}
  body: {fontFamily: Pretendard, fontSize: 0.97rem, fontWeight: 400}
  hint: {fontFamily: Pretendard, fontSize: 0.9rem, fontWeight: 400}
  chat: {fontFamily: Pretendard, fontSize: 15px, fontWeight: 400}
  ga-body: {fontFamily: Pretendard, fontSize: 16px, fontWeight: 500}
  ga-name: {fontFamily: Pretendard, fontSize: 1.02rem, fontWeight: 700}
  ga-room-title: {fontFamily: Pretendard, fontSize: 1.28rem, fontWeight: 700, lineHeight: 1.3}
  ga-room-list: {fontFamily: Pretendard, fontSize: 1.06rem, fontWeight: 700}
rounded:
  ga: {button: 24px, card: 22px, item: 16px, field: 18px, bubble: 22px, bubble-tail: 7px}
  na: {button: 8px, card: 8px, item: 7px, field: 8px, bubble: 8px, bubble-tail: 2px}
  da: {button: 10px, card: 12px, item: 10px, field: 12px, bubble: 16px, bubble-tail: 4px}
spacing: {1: 4px, 2: 8px, 3: 12px, 4: 16px, 5: 20px, 6: 24px, 8: 32px}
omitted: [motion]
---
# 우편함 디자인 기준

값의 출처: `public/css/look.css`, `tokens.css`. 코드와 다르면 코드가 맞고 이 파일을 고친다.

## Overview
주인공은 비서 얼굴과 말이고 틀은 조용하다. 누가 일하는지 얼굴 둘레의 불빛으로 먼저 알린다. 처음 열면 테마 가, 어두운 화면이다. 예전에 고른 색이 남은 기기도 첫 방문 때 한 번만 가 + 어둡게로 옮기고, "예전 모습으로"로 되돌릴 수 있다. 옛 화면(크림 바탕, 청록 단추, 명조 제목)을 기본으로 되살리지 않는다.

## Colors
- 테마마다 `fill`은 가장 중요한 단추, `mine`은 내 말풍선, `send`는 보내기, `unread`는 안 읽은 수. 그 밖에는 바탕과 글자색만 쓴다.
- 다의 `mine`과 고른 방은 그 방의 색(`room`)이다.
- 노랑은 일하는 중, 보라는 허락을 기다림, 초록은 다 함. 꾸미는 색으로 쓰지 않고 글자를 함께 적는다.
- 비서마다 색이 하나 있다(`look.css`의 `--tint`). 가에서만 남의 말풍선에 그 색을 26% 섞는다. 가에서는 사진이 없는 사람도 이름마다 정해지는 여섯 색 가운데 하나와 이름 첫 글자를 쓴다.

## Typography
본문은 Pretendard 하나. 테마 가의 옆 목록 제목과 첫 화면 큰 제목만 Jua를 쓴다. 굵기는 나와 다가 400, 500, 600(나는 중간 굵기도 600)이고, 가는 읽는 글 500, 이름과 제목과 단추 700 두 가지다. 가의 대화 글은 설정한 글자 크기보다 1px 크다(기본 16px). 새로 만드는 화면의 읽는 글은 14px 이상으로 한다. 지금 코드의 시각과 이름표에는 12px 안팎이 남아 있다.

## Layout
PC는 옆 목록 296px(가는 304px), 좁게 72px, 숨김의 세 상태. 폰은 대화가 먼저이고 얼굴 줄이 그 위에 있다. 머리줄은 PC 68px, 폰 58px 이상, 누르는 자리는 44px 이상.

## Elevation & Depth
면의 밝기 차이로 나눈다. 1px 선은 주로 나에서 쓰고, 가는 거의 쓰지 않는다. 그림자는 떠 있는 판에만. 얼굴의 불빛은 뜻이 있는 예외다.

## Shapes
비서와 사람은 동그라미, 방은 네모. 모서리 값은 위 테마별 값을 쓴다.

## Motion
일하는 점 셋만 1.4초로 움직인다. 움직임 줄이기를 켜면 멈춘다.

## Voice & Content Strategy
비서가 직접 말하듯 짧은 존댓말. "일하는 중", "답하는 중 · 7초"처럼 지금 일어나는 일을 적는다. API, 폴링 같은 말은 화면에 쓰지 않는다.

## Components
얼굴 줄 → 허락 카드 → 대화 → 쓰는 칸 순서. 대화의 얼굴은 40px(가는 44px), 가의 옆 목록과 폰 얼굴 줄은 50px, 옆 목록의 방 줄은 64px(나는 60px). 가의 옆 목록은 비서 제목과 개수를 숨긴다(접었거나 키보드로 오면 제목이 보인다). 공간은 큰 3D 그림 하나와 아래 한 줄로 고른다. 아이콘은 지금 있는 선 아이콘(20px, 굵기 1.75)만 쓴다.

## Do's and Don'ts
- 새 부품은 테마 변수로 만들어 가·나·다, 밝게·어둡게 여섯 가지에서 본다.
- 색을 직접 적지 않는다. 말풍선 안에 테두리 상자를 겹치지 않는다.
- 캐릭터를 다시 크게 키우지 않는다. 이모지 아이콘, 보라 그라데이션, 유리 효과를 쓰지 않는다.
- 미정: 실제 아이폰에서 확인한 뒤의 고칠 곳.
