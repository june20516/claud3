# GUI 시각 디자인(유자 팔레트 · 하프 틴트 & 헤어라인) Implementation Plan

> **agentic worker에게:** REQUIRED SUB-SKILL: 이 plan을 task 단위로 구현하려면 suberpower:subagent-driven-development(권장) 또는 suberpower:executing-plans를 사용하세요. Step은 추적을 위해 checkbox(`- [ ]`) 문법을 사용합니다.

**Goal:** spec 3a로 만든 GUI(시작 창·대화 창)에 사용자가 고른 시각 디자인을 입히고, 밝기 선택(시스템 / 밝게 / 어둡게)과 남은 Minor 4건을 merge 전에 끝낸다.

**Architecture:** 색은 팔레트 파일 하나(`src/gui/renderer/theme/yuzu.css`)의 CSS 변수로만 정의하고, 밝은 값은 `:root`, 어두운 값은 `@media (prefers-color-scheme: dark)` 안에 같은 이름으로 둔다. 밝기 선택은 main이 `nativeTheme.themeSource`로 정하고(화면의 `prefers-color-scheme`이 따라옴), 앱 설정 `config.json`의 `guiTheme`에 저장한다. 다른 팔레트는 같은 변수 이름의 파일 하나를 바꿔 끼우면 된다.

**Tech Stack:** Electron 45 (`nativeTheme`), React 19, CSS 변수, vitest

**Spec:** `docs/suberpowers/specs/2026-12-17-gui-shell-chat-design.md` (배치는 9절이 기준). 시각 디자인 기준은 사용자가 고른 시안 F(Stitch 프로젝트 8999603069386584524, 사본 `/private/tmp/claude-501/s/627216691500/scratchpad/stitch5/F.html`·`r-F.png`·`r-F-dark.png`). 시안과 spec이 다르면 spec이 이긴다(시안에 빠진 응답 머리 얼굴·이름, "항상 허용" 설명, 입력 안내 문구, placeholder는 spec대로).

## Global Constraints

- 렌더러 CSS의 색은 팔레트 파일의 변수만 쓴다. `styles.css`와 컴포넌트 인라인 스타일에 hex·`rgb(`·`rgba(`·`hsl(`·이름 색(`Canvas`·`Highlight` 포함)을 쓰지 않는다. 예외는 `highlight.js` 테마 import뿐.
- 유자 기준색: 밝게 `#5F6E0E`, 어둡게 `#C6D45A`. 유자는 강조(주 버튼·진행 표시·체크·포커스)에 좁게 쓰고, 면은 종이·세이지 단계, 구분은 1px 헤어라인. 그림자·그라데이션 없음.
- 글꼴: 본문 `"Pretendard", -apple-system, "Apple SD Gothic Neo", sans-serif`, 코드·경로·상태 줄 `"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace`. 글꼴 파일을 묶지 않는다(설치돼 있으면 쓰고 없으면 대체).
- 애니메이션을 넣으면 `prefers-reduced-motion: reduce`에서 끈다.
- 밝기 값은 `"system" | "light" | "dark"`, 기본 `"system"`. 메뉴 문구 "보기 > 화면 밝기 > 시스템 설정 따름 / 밝게 / 어둡게".
- spec 9절 배치·문구를 바꾸지 않는다. 사용자에게 보이는 문구는 한국어.
- `any` 금지, TDD, 터미널 화면 동작 불변.

## Review Focus

1. `config.json`의 `guiTheme`가 이상한 값(숫자·모르는 글)이면 경고 한 번 뒤 `system`으로 연다 — 창이 안 뜨거나 던지면 안 된다.
2. 메뉴에서 밝기를 바꿨는데 저장이 실패(파일 깨짐)하면 이번 실행에서는 바뀐 밝기를 쓰고 경고한다 — 메뉴 체크와 실제 화면이 어긋나면 안 된다.
3. 어두운 화면에서 diff·코드 블록·카드·시트·오버레이 글자가 바탕과 구별돼야 한다(밝은 값이 남은 곳이 없어야).
4. 색 변수 밖 색이 다시 들어오면 시험이 잡는다.
5. Minor 고침이 기존 시험(전체 vitest)을 깨지 않는다.

---

### Task 1: 화면 밝기 설정

**Files:**
- Modify: `src/userConfig.ts` (`guiTheme` 읽기·검증, `writeUserConfig` 패치 키)
- Modify: `src/gui/main/menu.ts` (보기 메뉴에 라디오 세 항목, `MenuActions.setTheme`)
- Modify: `src/gui/main/index.ts` (시작 때 `nativeTheme.themeSource` 적용, 메뉴 선택 때 적용·저장·메뉴 다시 만들기)
- Test: `test/userConfig.test.ts`, `test/gui/main/menu.test.ts` (기존 시험 파일 위치를 따름)

**Interfaces:**
- Produces: `type GuiTheme = "system" | "light" | "dark"`; `UserConfig.guiTheme?: GuiTheme`; `buildMenuTemplate`의 params에 `theme: GuiTheme`, `MenuActions.setTheme(theme: GuiTheme): void`.

- [x] 실패하는 시험: `guiTheme: "dark"` → 그대로, `guiTheme: 3`·`"blue"` → 경고 한 줄(값 포함)과 키 없음; 메뉴 템플릿의 "화면 밝기" 하위 세 항목이 `type: "radio"`이고 `theme` 값에 맞는 것만 `checked`, 클릭하면 `setTheme`에 그 값.
- [x] 실패 확인 → 구현 → 통과 확인(`npx vitest run <파일>`), `npm run typecheck`.
- [x] main: 시작 때 `nativeTheme.themeSource = config.guiTheme ?? "system"`; `setTheme`는 themeSource를 바꾸고 `writeUserConfig({ guiTheme })`(실패는 경고 문구, 이번 실행 값은 유지), 메뉴를 다시 만든다.
- [x] Commit.

### Task 2: 유자 팔레트와 화면 스타일

**Files:**
- Create: `src/gui/renderer/theme/yuzu.css` (색 변수만. 밝게 `:root`, 어둡게 `@media (prefers-color-scheme: dark) { :root { … } }`. 값은 시안 F의 `:root`·`[data-theme="dark"]` 블록을 기준으로, 시안이 변수 밖에 쓴 그림자·흰색은 변수로)
- Modify: `src/gui/renderer/styles.css` (전부 변수로, `.markdown p` 두 규칙 합치기, 시안 F의 인상: 영역마다 면 단계 + 1px 헤어라인, 둥근 모서리 4–8px, 주 버튼 유자 채움, 코드 블록 머리 줄)
- Modify: 렌더러 진입점(스타일 import 순서: 팔레트 → styles), 필요한 컴포넌트의 클래스만(배치·문구는 그대로)
- Create: `test/gui/renderer/styleColors.test.ts`

**Interfaces:**
- Produces: 변수 이름 묶음 `--c-bg`, `--c-surface`, `--c-surface-2`, `--c-surface-3`, `--c-line`, `--c-line-strong`, `--c-text`, `--c-text-2`, `--c-text-3`, `--c-brand`, `--c-on-brand`, `--c-brand-tint`, `--c-warn`, `--c-danger`, `--c-danger-tint`, `--c-add-bg`, `--c-add-fg`, `--c-del-bg`, `--c-del-fg`, `--c-overlay`, `--c-action`(행동 줄), `--c-monologue`. 다른 팔레트도 이 이름을 모두 정의해야 한다.

- [x] 실패하는 시험 `styleColors.test.ts`: (1) `styles.css`에서 `@import` 줄을 뺀 나머지에 색 리터럴(hex·rgb/rgba·hsl·`Canvas`·`Highlight`)이 0건, (2) `yuzu.css`의 밝은 블록과 어두운 블록이 위 변수 이름을 모두 정의하고 서로 같은 이름 집합, (3) `styles.css`가 쓰는 `var(--c-…)` 이름이 모두 팔레트에 있다, (4) `src/gui/renderer/**/*.tsx`의 `style={{…}}`에 색 리터럴이 없다.
- [x] 실패 확인 → 팔레트·스타일 작성 → 통과 확인, `npm run gui:build`.
- [ ] 화면별 확인(시험이 아닌 렌더링 확인은 사용자가 함): 대화 창 메뉴 줄(제목 가운데, 오른쪽 글자 버튼), 왼쪽 인격 패널(면 한 단계, 이모지 얼굴을 테두리 있는 큰 틀에, 이름 굵게, 행동 줄 `--c-action`, 음량 표시), 응답(말풍선 없음, 머리 얼굴·이름, 진행 줄 유자, 혼잣말 `--c-monologue`), 사용자 말 오른쪽 면 블록, diff(머리 줄 경로, 줄 번호, add/del 면), 권한 카드(한 줄, 주 버튼 유자), 입력창(헤어라인 틀), 상태 줄(창 전체 폭, 위 헤어라인, 고정폭 글꼴), 시트·팝오버·오버레이, 시작 창. (사용자 확인 항목: probe-results "spec 3a 사용자 확인"의 화면 디자인과 밝기)
- [x] Commit.

### Task 3: 남은 Minor 4건 (시험 먼저)

**Files:** `src/gui/main/conversationHost.ts`, `src/gui/main/index.ts`, `src/gui/main/shellEnv.ts`(또는 `.zlogout` 출력을 읽는 곳), 각 시험 파일

- [x] 교체(replace) 중에 보낸 말이 `conversation:reset`에 지워지지 않는다: 교체 중 보낸 말은 새 대화 첫 줄로 남는 시험 → 고침.
- [x] 닫힌 호스트의 늦은 `window:state`·warn·print는 창으로 보내지 않는다: `post` 앞에서 closed를 확인하는 시험 → 고침.
- [x] `deps.open`이 던지면 잠금이 풀린다: 던진 뒤 같은 동작을 다시 하면 열리는 시험 → 고침(`finally`).
- [x] 로그인 셸 환경 읽기에서 `.zlogout`이 찍는 출력이 마지막 변수 값에 붙지 않는다: 구분자 뒤 출력이 섞인 입력 시험 → 고침.
- [x] 전체 `npm test`, `npm run typecheck`. Commit.

### Task 4: 문서

- [x] spec 9절에 "시각 디자인" 단락(유자 팔레트, 하프 틴트 & 헤어라인, 밝기 선택과 저장 위치, 팔레트 바꿔 끼우기 규칙) 추가.
- [x] `CLAUDE.md` 구조 표: `src/userConfig.ts` 행에 `guiTheme`, GUI 행에 `theme/yuzu.css`·밝기 메뉴. README의 GUI 설명에 밝기 선택 한 줄.
- [x] Commit.
