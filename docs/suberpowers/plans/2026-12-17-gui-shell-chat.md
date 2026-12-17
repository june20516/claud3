# GUI 뼈대와 대화 창 (spec 3a) Implementation Plan

> **agentic worker에게:** REQUIRED SUB-SKILL: 이 plan을 task 단위로 구현하려면 suberpower:subagent-driven-development(권장) 또는 suberpower:executing-plans를 사용하세요. Step은 추적을 위해 checkbox(`- [ ]`) 문법을 사용합니다.

**Goal:** Dock에서 연 Electron 앱으로 지금 터미널판의 대화 기능을 모두 쓰게 한다(시작 창, 대화 창 여러 개, 인격 하나는 창 하나에서만).

**Architecture:** `src/main.ts`의 조립을 `src/app/`(프로세스당 `createAppServices`, 대화마다 `openConversation`)으로 나눠 터미널과 Electron main이 함께 쓴다. Electron main(`src/gui/main/`)이 창마다 대화 호스트를 두고 `HarnessEvent`·권한·질문 요청을 타입이 정해진 IPC(`src/gui/shared/ipc.ts`)로 화면에 보낸다. 화면(`src/gui/renderer/`)은 React 19이고 하네스 타입과 순수 모듈만 import한다.

**Tech Stack:** TypeScript(NodeNext·ESM), Electron, electron-vite(Vite ≥ 8.4), React 19 + react-dom, react-markdown + remark-gfm + rehype-highlight, `diff`, electron-builder, vitest(+ jsdom, @testing-library/react, @testing-library/user-event).

**Spec:** `docs/suberpowers/specs/2026-12-17-gui-shell-chat-design.md` (근거: `docs/gui/`, spec 1·2)

## Global Constraints

- 답·문구·주석·commit 메시지는 한국어. 사용자에게 보이는 GUI 문구는 `src/gui/renderer/messages.ts` 한 곳에 키로 둔다(D14). 코어가 만드는 문구는 그대로 한국어.
- `any` 금지. `unknown`에서 좁힌다. TDD: 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다.
- 자동 테스트에서 실제 API를 부르지 않고 실제 Electron을 띄우지 않는다. SDK는 `queryFn` 주입, 구조화 호출은 `test/fakeModelClient.ts`, Electron 객체는 가짜로 넣는다.
- API 키는 키체인(`readApiKey`)에서 읽어 실행기 팩토리와 `ModelClient`에만 넘긴다. 화면(renderer)·IPC·파일·로그로 보내지 않는다.
- 사용자의 `~/.claude`는 읽기만 한다. 테스트는 임시 폴더를 쓴다.
- 앱 이름을 코드·문구에 박지 않는다. 제품 이름은 `package.json`의 `productName` 하나에서 읽는다(main은 `app.getName()`). 문서는 "앱"·"앱 설정 폴더"로 쓴다.
- Electron 보안: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, CSP(`default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'`), preload는 `contextBridge.exposeInMainWorld("app", …)` 하나만. 외부 링크는 `shell.openExternal`로만 열고 창 안 이동(`will-navigate`)과 새 창(`setWindowOpenHandler`)은 막는다.
- Vite는 `>= 8.4`만 쓴다(CVE-2026-140097, GHSA-p4f5-76q4-ffq7). 개발 서버는 localhost에만 열고 `--host`·`server.host`를 쓰지 않는다.
- 화면(`src/gui/renderer/**`)은 `node:`·`electron`·SDK·MCP SDK를 import하지 않는다. 다른 `src` 모듈은 `import type`이거나 아래 순수 모듈 목록만 import한다: `src/permissionModes.ts`, `src/harness/toolSummary.ts`, `src/harness/guards.ts`, `src/historyFilter.ts`, `src/diffModel.ts`, `src/gui/shared/**`. (Task 6의 경계 시험이 지킨다)
- 하네스(`src/harness/**`)의 기존 경계(SDK·persona import 금지)를 깨지 않는다(`test/harness-boundary.test.ts`).
- 터미널 화면(Ink·plain)과 `npm run dev`·`npm run build`·전역 명령 동작은 바뀌지 않는다. 기존 테스트는 모두 통과해야 한다.
- 앱 설정 폴더는 `configDir()`(`CLAUD3_CONFIG_DIR`로 바꿈). GUI 상태 파일은 `<configDir>/gui/state.json`, 입력 기록은 `<configDir>/history`(터미널과 공유).
- 권한 모드 목록·순환은 `PERMISSION_MODES`·`CYCLE_PERMISSION_MODES`·`PERMISSION_MODE_DESCRIPTIONS`(`src/permissionModes.ts`)를 쓴다. 화면 모드 목록에 `bypass`를 넣지 않는다.
- 결과 글 상한은 `TOOL_RESULT_MAX_CHARS`(4,000자), 이전 대화는 마지막 100줄, 빈 화면 세션 목록은 8개, 최근 프로젝트는 20개, 로그인 셸 환경 시간 제한 5초.
- Git: 브랜치는 `--no-track`, 확인은 `git status -sb`. commit 끝에 두 줄:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` / `Claude-Session: https://claude.ai/code/session_01KrC1eUZub3BS4szunhHKWX`

## Review Focus

1. 한글 IME 조합 중 Enter(`compositionstart`~`compositionend`, `isComposing`)와 조합 직후 첫 Enter: 보내지 않아야 한다 → Task 15 테스트.
2. 같은 인격을 두 경로(⌘K에서 그 인격의 세션 고르기, 새 창 시트에서 그 인격 고르기)로 동시에 열기: 두 번째는 첫 창을 앞으로 가져오고 새 대화를 열지 않아야 한다 → Task 10 테스트.
3. 권한·질문 요청이 떠 있는 채로 창을 닫거나 화면이 다시 불러와짐: 남은 요청은 거절(권한)·답하지 않음(질문)으로 끝나 실행기가 멈추지 않아야 하고, 다시 불러온 화면에는 기다리던 요청이 다시 떠야 한다 → Task 11 테스트.
4. 받는 중 마크다운이 코드 블록 안(``` 한 번만 열림)이나 표 머리 줄 직후에 끊김: 깨진 렌더 없이 열린 블록을 닫아 그려야 한다 → Task 14 테스트.
5. `gui/state.json`·`config.json`이 깨졌거나 모르는 키·잘못된 타입: 앱이 뜨고 기본값으로 시작하며, `showThinking`을 쓸 때 다른 키를 지우지 않아야 한다 → Task 3·9 테스트.

---

## 파일 구조

| 경로 | 책임 | Task |
|---|---|---|
| `src/historyFilter.ts` | 기록 항목 거르기 `isVisibleEntry`·`userText`(순수, `sessionHistory.ts`에서 옮김) | 1 |
| `src/diffModel.ts` | Edit·Write 입력 → diff 줄 모델(순수, `diff` 패키지) | 1 |
| `src/persona/face.ts` | 기분 읽기 → 얼굴 이모지 `faceFor`(Ink에서 옮김) | 1 |
| `src/persona/display.ts` | 화면용 인격 표시 `personaDisplay` | 4 |
| `src/app/services.ts`, `src/app/conversation.ts` | 앱 코어 | 5 |
| `src/gui/shared/ipc.ts`, `src/gui/shared/product.ts` | IPC 계약 타입, 제품 이름 읽기 | 7 |
| `src/gui/preload/index.ts` | `window.app` API | 7 |
| `src/gui/main/shellEnv.ts` | 로그인 셸 환경 | 8 |
| `src/gui/main/appState.ts` | `gui/state.json` | 9 |
| `src/gui/main/windowManager.ts` | 창 목록·인격 잠금 | 10 |
| `src/gui/main/conversationHost.ts` | 창 하나의 대화 ↔ IPC | 11 |
| `src/gui/main/index.ts`, `src/gui/main/menu.ts`, `src/gui/main/projectOpen.ts`, `src/gui/main/windows.ts` | 앱 수명·메뉴·프로젝트 열기·BrowserWindow 만들기 | 12 |
| `src/gui/renderer/chat/state.ts` | `HarnessEvent` → 대화 항목 리듀서 | 13 |
| `src/gui/renderer/markdown/*`, `src/gui/renderer/chat/{Message,Monologue,ToolLine,DiffView}.tsx` | 대화 그리기 | 14 |
| `src/gui/renderer/input/InputBox.tsx` | 입력창 | 15 |
| `src/gui/renderer/cards/*` | 질문·권한·계획 카드 | 16 |
| `src/gui/renderer/chat/{PersonaPanel,StatusBar}.tsx` | 인격 패널·상태 줄 | 17 |
| `src/gui/renderer/sheets/*`, `src/gui/renderer/chat/EmptyScreen.tsx` | 시트·빈 화면 | 18 |
| `src/gui/renderer/chat/ChatWindow.tsx`, `src/gui/renderer/main.tsx`, `src/gui/renderer/index.html` | 대화 창 조립 | 19 |
| `src/gui/renderer/start/StartWindow.tsx` | 시작 창 | 20 |
| `electron.vite.config.ts`, `electron-builder.config.mjs`, `tsconfig.gui.json`, `scripts/promote.sh`, `scripts/rollback.sh` | 빌드·패키징·승격 | 6·21 |

---

### Task 0: probe — 생각 요약이 SDK로 오는가

> 실행하지 않았다(실제 API 크레딧을 쓰는 확인). 사용자 확인 목록(`probe-results.md`의 "spec 3a 사용자 확인")으로 넘김. 아래 체크박스는 비워 둔다.

**Files:**
- Create: 버릴 스크립트 `/private/tmp/…/scratchpad/probe-thinking.ts`(저장소 밖)
- Modify: `docs/suberpowers/notes/probe-results.md`

- [ ] **Step 1:** 버릴 스크립트로 `query({ prompt, options: { model: "claude-haiku-5-5", thinking: { type: "adaptive", display: "summarized" }, includePartialMessages: true, settingSources: [], env: { ANTHROPIC_API_KEY } } })`를 한국어 질문 한 번("1부터 20까지 소수를 단계별로 찾아 줘")으로 돌린다. 키는 `readApiKey()`로 읽어 env로만 넘기고 출력하지 않는다.
- [ ] **Step 2:** `stream_event`의 `content_block_delta` 중 `thinking_delta`의 글 길이 합과 첫 80자, 언어(한글 포함 여부)를 기록한다. `display`를 빼고 한 번 더 돌려 글이 비는지 비교한다.
- [ ] **Step 3:** `probe-results.md`에 "spec 3a probe 1" 절로 결과(옵션 이름, 글이 오는지, 언어, 비용)를 적는다. 글이 오지 않으면 Task 3의 실행기 변경을 "옵션만 넘기고 화면은 빈 생각을 그리지 않음"으로 두고 결과에 적는다.
- [ ] **Step 4: Commit** — `docs: spec 3a probe 1 결과(생각 요약)`

---

### Task 1: 화면이 쓸 순수 모듈로 나누기

**Files:**
- Create: `src/historyFilter.ts`, `src/diffModel.ts`, `src/persona/face.ts`
- Modify: `src/sessionHistory.ts`(거르기는 `historyFilter`에서 import·re-export), `src/ui/ink/PersonaPanel.tsx`(`faceFor`를 `face.ts`에서 import·re-export), `src/persona/memory/segment.ts` 등 `userText` 사용처의 import 경로
- Test: `test/historyFilter.test.ts`, `test/diffModel.test.ts`, `test/persona-face.test.ts`

**Interfaces:**
- Produces:
  - `isVisibleEntry(entry: RecordEntry): boolean`, `userText(text: string): string | undefined` (`src/historyFilter.ts`, 동작은 지금 `sessionHistory.ts`와 같음, `node:` import 없음)
  - `type DiffLine = { kind: "add" | "remove" | "context"; text: string; oldNo?: number; newNo?: number }`
  - `editDiff(toolName: string, input: Record<string, unknown>): { path: string; lines: DiffLine[]; added: number; removed: number } | undefined` (`src/diffModel.ts`): Edit는 `old_string`→`new_string`(줄 번호는 1부터, 앞뒤 문맥 없음), MultiEdit는 `edits`를 차례로 이어 붙임, Write는 `content` 전체를 add(기존 파일과의 비교는 3b), 그 밖·형식이 틀리면 undefined. `diff` 패키지의 `diffLines`만 쓴다.
  - `faceFor(reading: MoodReading): string` (`src/persona/face.ts`, 지금 표 그대로)

- [x] **Step 1: 실패하는 테스트**
  - `historyFilter`: 기존 `sessionHistory` 테스트 중 거르기 사례를 옮겨 `isVisibleEntry`가 `agentId` 있는 항목·`source: "injected"` 입력·compact를 거짓으로, `userText("/clear")`가 undefined, `userText("  ")`가 undefined.
  - `diffModel`: `editDiff("Edit", { file_path: "a.ts", old_string: "a\nb", new_string: "a\nc" })` → `removed: 1, added: 1`, 줄 `[{context "a"}, {remove "b"}, {add "c"}]`; `editDiff("Write", { file_path: "n.ts", content: "x\ny" })` → `added: 2, removed: 0`; `editDiff("Bash", {command: "ls"})` → undefined; `old_string`이 숫자면 undefined.
  - `face`: `faceFor({ direction: null, intensity: "calm" })` → `"😐"`, `faceFor({ direction: "hot", intensity: "extreme" })` → `"🤬"`.
  - 소스 시험: 세 파일 내용에 `from "node:` 가 없다.
- [x] **Step 2:** `npx vitest run test/historyFilter.test.ts test/diffModel.test.ts test/persona-face.test.ts` → FAIL(모듈 없음)
- [x] **Step 3:** 구현하고 기존 사용처 import를 바꾼다(re-export로 기존 import도 동작).
- [x] **Step 4:** `npx vitest run` 전체 → PASS, `npm run typecheck` → 통과
- [x] **Step 5: Commit** — `refactor: 화면이 쓸 기록 거르기·diff 모델·얼굴을 순수 모듈로 나눈다`

---

### Task 2: 권한 요청에 입력과 묻는 이유

**Files:**
- Modify: `src/harness/prompts.ts`, `src/harness/permissions.ts`, `src/harness/permissionRules/`(맞은 규칙 글을 돌려주는 함수가 없으면 더함), `src/ui/plain.ts`, `src/ui/ink/PermissionDialog.tsx`
- Test: `test/harness-permissions.test.ts`, `test/ink-components.test.tsx`(또는 해당 plain 테스트)

**Interfaces:**
- Produces: `PermissionRequest.input?: Record<string, unknown>`, `PermissionRequest.askReason?: string`.
  - ask 규칙이 맞으면 `askReason = \`묻기 규칙 ${rule} 때문에 묻습니다\``(`rule`은 맞은 규칙 원문, 여러 개면 첫 규칙), `PreToolUse` 훅의 ask면 `"훅이 확인을 요청해 묻습니다"`. 둘 다면 규칙 문구.
  - 계획 승인 요청(`plan`)에는 `input`·`askReason`을 넣지 않는다.

- [x] **Step 1: 실패하는 테스트**
  - 게이트: ask 규칙 `Bash(git push:*)`이 맞는 `git push` 호출 → prompter가 받은 요청의 `askReason === "묻기 규칙 Bash(git push:*) 때문에 묻습니다"`, `input`이 도구 입력과 같다, `alwaysAllow` 없음.
  - 게이트: 훅 ask(`hookAsked` 참) → `askReason === "훅이 확인을 요청해 묻습니다"`.
  - 게이트: 규칙 없는 일반 카드 → `askReason` 없음, `input` 있음.
  - plain·Ink: `askReason`이 있으면 카드에 그 줄이 보인다.
- [x] **Step 2:** 해당 테스트 실행 → FAIL
- [x] **Step 3:** 구현. 규칙 맞추기는 기존 `rulesMatch`와 같은 판단을 쓰는 "맞은 첫 규칙 찾기"를 같은 모듈에 둔다(판단 로직 복제 금지).
- [x] **Step 4:** `npx vitest run` → PASS
- [x] **Step 5: Commit** — `feat: 권한 요청에 도구 입력과 묻는 이유를 담는다`

---

### Task 3: `showThinking` 설정과 생각 요약 받기

**Files:**
- Modify: `src/userConfig.ts`, `src/runner/claudeSdk/runner.ts`(또는 옵션을 만드는 곳)
- Test: `test/userConfig.test.ts`, `test/runner-claudeSdk*.test.ts`(옵션 구성 테스트가 있는 파일)

**Interfaces:**
- Produces: `UserConfig.showThinking?: boolean`. `readUserConfig`는 불리언이 아니면 `showThinking 값을 무시했습니다: <JSON>` 경고만 내고 키를 넣지 않는다. `writeUserConfig({ showThinking })`로 쓴다(기존 함수, 다른 키 보존). 읽는 쪽 기본값은 `config.showThinking ?? true`.
- 실행기: 연결 옵션에 `thinking: { type: "adaptive", display: "summarized" }`를 늘 넣는다(Task 0 결과에 따라). 터미널 화면은 지금처럼 `thinking_delta`를 그리지 않는다.

- [x] **Step 1: 실패하는 테스트**
  - `{"showThinking": false}` → `config.showThinking === false`; `{"showThinking": "no"}` → 키 없음 + 경고 1개; 깨진 JSON의 기존 동작 유지.
  - `writeUserConfig({ showThinking: false })`가 `{"permissionMode":"plan","holidays":["2026-12-25"]}`의 두 키를 보존한다.
  - 실행기가 `queryFn`에 넘긴 옵션의 `thinking`이 `{ type: "adaptive", display: "summarized" }`다.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** `npx vitest run` → PASS
- [x] **Step 5: Commit** — `feat: 생각 요약을 받고 showThinking 설정을 둔다`

---

### Task 4: 화면용 인격 표시

**Files:**
- Create: `src/persona/display.ts`
- Test: `test/persona-display.test.ts`

**Interfaces:**
- Consumes: `PersonaSnapshot`(`src/persona/runtime.ts`), `faceFor`(Task 1)
- Produces:
  ```ts
  export interface PersonaDisplay { name: string; displayName: string; summary: string; color: string; face: string; latestAction?: string }
  export function personaColor(name: string): string // "hsl(H 55% 45%)", H = 이름 UTF-16 코드 합 % 360
  export function personaDisplay(snapshot: PersonaSnapshot, latestAction?: string): PersonaDisplay
  ```
  수치(stress·dopamine·관계·기억)를 담지 않는다.

- [x] **Step 1: 실패하는 테스트** — `personaDisplay`가 `face === faceFor(snapshot.reading)`, `displayName`·`summary`가 프로필 값, 결과 객체의 키가 정확히 `["name","displayName","summary","color","face"]`(+`latestAction`이 있을 때만)이다. `personaColor("yuri")`가 같은 입력에 같은 값이고 `/^hsl\(\d+ 55% 45%\)$/`.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: 화면용 인격 표시(수치 없음)`

---

### Task 5: 앱 코어 분리

**Files:**
- Create: `src/app/services.ts`, `src/app/conversation.ts`
- Modify: `src/main.ts`(얇은 진입점), `src/runner/claudeSdk/factory.ts`(`claudeExecutablePath?` 옵션)
- Test: `test/app-conversation.test.ts`, 기존 `test/main.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // src/app/services.ts
  export interface AppServicesOptions {
    apiKey: string; userConfig: UserConfig; onWarning: (message: string) => void;
    homeDir?: string; configDir?: string;
    /** 테스트·GUI 패키징용. 없으면 createChatSdkRunner/createResearchSdkRunner */
    runners?: { chat: () => Runner; research: () => Runner };
    claudeExecutablePath?: string;
  }
  export interface AppServices {
    userConfig: UserConfig; harnessStore: HarnessStore; records: RecordStore; modelClient: ModelClient;
    notices: NoticeChannel; migration: MigrationStatus; configWarning: (message: string) => void;
    resolveConfig(cwd: string): (onWarning: (m: string) => void) => Promise<ResolvedHarnessConfig>;
    importDeps(cwd: string, interactive: boolean): ImportFlowDeps;
    chatRunner(): Runner; researchRunner(): Runner;
  }
  export function createAppServices(options: AppServicesOptions): AppServices
  // src/app/conversation.ts
  export interface OpenConversationParams {
    cwd: string; persona?: string; prompter: PermissionPrompter; asker: UserQuestionPrompter;
    model?: string; initialMode: PermissionMode; interactive: boolean;
  }
  export interface Conversation {
    session: HarnessSession;
    persona?: Pick<PersonaRuntime, "snapshot" | "subscribe">;
    commandContext: Omit<CommandContext, "print" | "pickSession" | "askQuestions" | "commandSignal">;
    beforeStart: (io: StartupIo) => Promise<void>;
    pendingProposal: boolean;
    bindGrowthAsker(asker: UserQuestionPrompter | undefined): void;
    close(): Promise<void>;
  }
  export type OpenConversationResult = { ok: true; conversation: Conversation } | { ok: false; message: string };
  export function openConversation(services: AppServices, params: OpenConversationParams): Promise<OpenConversationResult>
  ```
  `startMigration`·`summarizeMigrationWarnings`·`waitForMigrationBeforeExit`·`createChatSession`은 `src/app/`로 옮기고 `main.ts`에서 re-export해 기존 테스트 import를 유지한다. `close()`는 `session.close()` 뒤 인격 런타임 정리(지금 종료 경로와 같은 것). 팩토리 두 개는 `claudeExecutablePath`가 있으면 SDK 옵션 `pathToClaudeCodeExecutable`로 넘긴다.

- [x] **Step 1: 실패하는 테스트**
  - `openConversation`(가짜 `runners`, `persona` 없음, 임시 configDir) → `ok`, `commandContext.session === conversation.session`, `commandContext.importFlow.cwd === cwd`, `pendingProposal === false`.
  - 없는 인격 이름 → `{ ok: false }`이고 `message`가 `openPersona`의 실패 문구.
  - 두 번 열면 `services.records`·`harnessStore`가 같은 객체(공용).
  - 팩토리: `claudeExecutablePath: "/x/claude"` → `queryFn`에 넘긴 옵션의 `pathToClaudeCodeExecutable === "/x/claude"`, 없으면 키 없음.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 조립 코드를 옮기고 `main()`은 인자 → `readApiKey` → `readUserConfig` → `createAppServices` → `openConversation` → 화면 실행 → `waitForMigrationBeforeExit`만 남긴다. 동작(출력 문구·종료 코드·시작 명령·`growthAskerFor`)은 바꾸지 않는다.
- [x] **Step 4:** `npx vitest run` 전체 → PASS(기존 2614개 포함), `npm run typecheck`·`npm run build` → 통과
- [x] **Step 5: Commit** — `refactor: 조립 코드를 앱 코어(services·conversation)로 나눈다`

---

### Task 6: Electron 뼈대와 화면 경계 시험

**Files:**
- Create: `electron.vite.config.ts`, `tsconfig.gui.json`, `src/gui/main/index.ts`(빈 창 하나), `src/gui/preload/index.ts`(빈 API), `src/gui/renderer/index.html`, `src/gui/renderer/main.tsx`, `test/gui-boundary.test.ts`
- Modify: `package.json`(의존성·스크립트·`main`·`productName`), `tsconfig.json`(`exclude: ["src/gui"]`), `tsconfig.test.json`, `vitest.config.ts`, `.gitignore`(`out/`, `release/`)

**Interfaces:**
- Produces:
  - 스크립트: `gui:dev`(`electron-vite dev`), `gui:build`(`electron-vite build`), `typecheck`에 `tsc -p tsconfig.gui.json` 추가.
  - `package.json`: `"main": "out/main/index.js"`, `"productName"`(지금 앱 이름 그대로).
  - 출력 `out/{main,preload,renderer}`. main은 ESM, preload는 `rollupOptions.output.format: "cjs"`(sandbox preload는 ESM 불가) → `out/preload/index.cjs`.
  - `tsconfig.gui.json`: `src/gui/**`와 그것이 import하는 `src` 파일, `lib: ["ES2023","DOM","DOM.Iterable"]`, `jsx: "react-jsx"`, `noEmit`.
  - vitest: `test/gui-*.test.tsx`는 파일 첫 줄 `// @vitest-environment jsdom`.

- [x] **Step 1:** electron, electron-vite, react-dom, @vitejs/plugin-react, @types/react-dom, jsdom, @testing-library/react, @testing-library/user-event를 devDependencies로(react-markdown·remark-gfm·rehype-highlight는 Task 14) 설치한다. 설치 전에 Context7로 electron-vite 설정·Electron `BrowserWindow` 보안 옵션 문서를 확인한다. `npm ls vite`가 8.4 이상인지 확인한다.
- [x] **Step 2: 실패하는 경계 시험** `test/gui-boundary.test.ts` — `test/harness-boundary.test.ts`의 import 훑기 방식으로 `src/gui/renderer/**`에서 닿는 모든 모듈을 따라가며, `import type`이 아닌 import가 (a) `node:`·`electron`·`@anthropic-ai/`·`@modelcontextprotocol/` 패키지, (b) 허용 목록(Global Constraints) 밖의 `src` 파일이면 위반으로 모은다. 기대: 위반 `[]`. 또 `src/gui/main/index.ts` 소스에 `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`가 있다.
- [x] **Step 3:** `npx vitest run test/gui-boundary.test.ts` → FAIL(파일 없음)
- [x] **Step 4:** 뼈대 구현: main은 single instance lock, 창 하나(보안 옵션, CSP 헤더, `will-navigate`·`setWindowOpenHandler` 차단 → 외부 URL은 `shell.openExternal`), renderer는 "준비 중" 한 줄.
- [x] **Step 5:** `npx vitest run` → PASS, `npm run typecheck` → 통과, `npm run gui:build` → `out/main/index.js`·`out/preload/index.cjs`·`out/renderer/index.html` 생성. `npm run build`(터미널 `dist/`)에 `src/gui`가 들어가지 않음을 `ls dist`로 확인.
- [x] **Step 6: Commit** — `feat: Electron 뼈대와 화면 import 경계 시험`

---

### Task 7: IPC 계약과 preload

**Files:**
- Create: `src/gui/shared/ipc.ts`, `src/gui/shared/product.ts`
- Modify: `src/gui/preload/index.ts`
- Test: `test/gui-ipc.test.ts`

**Interfaces:**
- Produces (`src/gui/shared/ipc.ts`, I/O 없음):
  ```ts
  export type PermissionCardRequest = Omit<PermissionRequest, "signal">;
  export type QuestionSource = "ask_user" | "command" | "startup";
  export type QuestionCardRequest = Omit<UserQuestionRequest, "signal"> & { source: QuestionSource };
  export type ScreenPhase = "loading" | "startup" | "empty" | "chat" | "error";
  export interface WindowState {
    windowId: number; cwd: string; cwdLabel: string; branch?: string; persona: PersonaDisplay;
    model?: string; mode: PermissionMode; sessionCostUsd: number; totalCostUsd: number;
    phase: ScreenPhase; errorMessage?: string; migrating: boolean; busy: boolean;
  }
  export interface SessionCard { sessionId: string; title: string; lastModified: number; persona?: string;
    resumable: boolean; reason?: string; openInWindow?: number }
  export interface PersonaCard { name: string; displayName: string; summary: string; color: string; face: string; openInWindow?: number }
  export interface RecentProject { path: string; label: string; lastUsedAt: string; lastPersona?: string; missing: boolean }
  export type MainToRenderer =
    | { channel: "session:event"; event: HarnessEvent }
    | { channel: "persona:display"; display: PersonaDisplay }
    | { channel: "notice"; text: string; level: "info" | "warn" }
    | { channel: "permission:request"; id: number; request: PermissionCardRequest }
    | { channel: "question:request"; id: number; request: QuestionCardRequest }
    | { channel: "request:cancel"; id: number }
    | { channel: "command:print"; text: string }
    | { channel: "window:state"; state: WindowState }
    | { channel: "settings:changed"; settings: { showThinking: boolean } }
    | { channel: "ui:open"; target: "sessionSheet" | "newConversation" | "newWindow" | "compact" | "find" | "focusInput" | "togglePersonaPanel" }
    | { channel: "find:result"; matches: number; active: number };
  export interface AppApi {
    on(listener: (message: MainToRenderer) => void): () => void;
    ready(): Promise<void>;                         // 화면이 구독을 마쳤다 → main이 상태·기다리던 요청을 다시 보냄
    send(text: string, files: string[]): Promise<void>;
    interrupt(): Promise<void>; compact(instruction?: string): Promise<void>;
    setMode(mode: PermissionMode): Promise<void>; setModel(model: string): Promise<void>;
    listModels(): Promise<ModelOption[]>;
    runCommand(line: string): Promise<void>;
    answerPermission(id: number, decision: PermissionDecision): Promise<void>;
    answerQuestion(id: number, answers: UserQuestionAnswers | undefined): Promise<void>;
    listSessions(): Promise<SessionCard[]>; listPersonas(): Promise<PersonaCard[]>;
    newConversation(persona: string, inNewWindow: boolean): Promise<void>;
    openSession(sessionId: string, inNewWindow: boolean): Promise<void>;
    readHistory(): Promise<string[]>; appendHistory(line: string): Promise<void>;
    listRecentProjects(): Promise<RecentProject[]>; openProject(path?: string): Promise<void>;
    removeRecentProject(path: string): Promise<void>; retryApiKey(): Promise<void>;
    setPanels(panels: { personaWidth: number; personaCollapsed: boolean }): Promise<void>;
    findInPage(text: string, forward: boolean): Promise<void>;  // webContents.findInPage, 결과는 find:result
    stopFindInPage(): Promise<void>;
    pathForFile(file: File): string;              // webUtils.getPathForFile
  }
  export const INVOKE_CHANNELS: readonly (keyof Omit<AppApi, "on" | "pathForFile">)[];
  export const MAIN_CHANNEL = "app:message";
  export function isMainToRenderer(value: unknown): value is MainToRenderer;
  ```
  `ModelOption`은 하네스 타입을 쓴다. `src/gui/shared/product.ts`: `productName(app: { getName(): string }): string`.
- preload: `contextBridge.exposeInMainWorld("app", api)`. 각 메서드는 `ipcRenderer.invoke("app:<이름>", …)`, `on`은 `MAIN_CHANNEL` 구독(값을 `isMainToRenderer`로 거름), `pathForFile`은 `webUtils.getPathForFile`.

- [x] **Step 1: 실패하는 테스트**
  - `INVOKE_CHANNELS`가 `AppApi`의 `on`·`pathForFile`을 뺀 메서드 이름과 같은 집합(타입 시험 `satisfies` + 값 비교).
  - `isMainToRenderer({ channel: "window:state", state: {...} })` 참, `{ channel: "x" }` 거짓, `null` 거짓.
  - 모든 `MainToRenderer` 예시 값이 `structuredClone`을 통과하고 원본과 `toEqual`.
  - preload: 가짜 `contextBridge`·`ipcRenderer`를 `vi.mock("electron")`으로 넣고 `send("a", ["/f"])`가 `invoke("app:send", "a", ["/f"])`를 부른다, `on`이 거른 메시지만 리스너에 넘긴다.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** → PASS, `npm run typecheck`
- [x] **Step 5: Commit** — `feat: GUI IPC 계약과 preload API`

---

### Task 8: 로그인 셸 환경

**Files:**
- Create: `src/gui/main/shellEnv.ts`
- Test: `test/gui-shellEnv.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ShellRunner = (shell: string, args: string[], timeoutMs: number) => Promise<{ exitCode: number; stdout: string }>;
  export function parseEnvNul(output: string): Record<string, string>   // "K=V\0K2=V2\0", 값에 줄바꿈·= 허용
  export async function loadLoginShellEnv(params: { shell?: string; run?: ShellRunner; timeoutMs?: number }): Promise<{ env: Record<string, string> } | { error: string }>
  export function applyShellEnv(target: NodeJS.ProcessEnv, env: Record<string, string>): void // ELECTRON_로 시작하는 키는 덮지 않음
  ```
  명령은 `<shell> -ilc 'env -0'`, 셸 기본값 `process.env.SHELL ?? "/bin/zsh"`, 시간 제한 5000ms.

- [x] **Step 1: 실패하는 테스트** — `parseEnvNul("A=1\0B=x=y\0C=line1\nline2\0")` → `{A:"1",B:"x=y",C:"line1\nline2"}`; 종료 코드 1 → `{ error }`; 러너가 시간 초과로 reject → `{ error }`(메시지에 "5초"); `applyShellEnv`가 `PATH`는 덮고 `ELECTRON_RUN_AS_NODE`는 그대로 둔다.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현(기본 러너는 `execFile`, `timeout` 옵션)
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 시작 때 로그인 셸 환경을 읽는다`

---

### Task 9: 앱 상태 파일

**Files:**
- Create: `src/gui/main/appState.ts`
- Test: `test/gui-appState.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface AppState {
    recentProjects: { path: string; lastUsedAt: string; lastPersona?: string }[];
    lastPersona?: string;
    panels: { personaWidth: number; personaCollapsed: boolean };   // 기본 { 280, false }
    windowBounds?: { x: number; y: number; width: number; height: number };
  }
  export const RECENT_PROJECT_LIMIT = 20;
  export function parseAppState(raw: unknown, warn: (m: string) => void): AppState
  export function createAppStateStore(params: { file: string; onWarning: (m: string) => void }): {
    read(): Promise<AppState>;
    update(patch: (state: AppState) => AppState): Promise<AppState>;   // 직렬화, 임시 파일 → rename
  }
  export function touchRecentProject(state: AppState, path: string, persona: string, now: Date): AppState
  ```

- [x] **Step 1: 실패하는 테스트** — 파일 없음 → 기본값; 깨진 JSON → 기본값 + 경고 1개 + 다음 `update`가 정상 파일로 덮음; `recentProjects`에 문자열이 섞이면 그 항목만 버림; 모르는 최상위 키는 버림; `touchRecentProject`가 같은 경로를 맨 앞으로 옮기고 `lastPersona`·`lastUsedAt` 갱신, 21개째는 잘림, 앱 전체 `lastPersona`도 갱신; 동시에 `update` 두 번 → 두 변경 모두 남음; 쓰는 중 실패하면 원래 파일 유지(임시 파일 경로 사용 확인).
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 앱 상태 파일(최근 프로젝트·마지막 인격·패널)`

---

### Task 10: 창 관리자와 인격 잠금

**Files:**
- Create: `src/gui/main/windowManager.ts`
- Test: `test/gui-windowManager.test.ts`

**Interfaces:**
- Produces (Electron을 모름):
  ```ts
  export interface ManagedWindow { id: number; kind: "start" | "chat"; cwd?: string; persona?: string; sessionId?: string; focus(): void }
  export function createWindowManager(): {
    add(window: ManagedWindow): void; remove(id: number): void; get(id: number): ManagedWindow | undefined;
    chatWindows(): ManagedWindow[];
    /** 인격을 잡는다. 다른 창이 잡고 있으면 그 창을 돌려주고 잡지 않는다 */
    claimPersona(id: number, persona: string): { ok: true } | { ok: false; holder: ManagedWindow };
    holderOfPersona(persona: string): ManagedWindow | undefined;
    holderOfSession(sessionId: string): ManagedWindow | undefined;
    setSession(id: number, sessionId: string | undefined): void;
    /** 이미 열린 창이 있으면 focus()하고 true */
    focusIfOpen(target: { persona?: string; sessionId?: string }, exceptId?: number): boolean;
  }
  ```

- [x] **Step 1: 실패하는 테스트** — 창 1이 `yuri`를 잡으면 창 2의 `claimPersona(2,"yuri")`가 `{ ok:false, holder: 창1 }`; 창 1이 `mio`로 바꾸면(`claimPersona(1,"mio")`) `yuri`가 풀린다; `remove(1)`이 잡은 인격을 놓는다; `focusIfOpen({ sessionId })`가 그 세션 창의 `focus`를 한 번 부르고 true; 같은 창(`exceptId`)이면 false; Review Focus 2: 창 1이 `yuri`, ⌘K로 `yuri` 세션 고르기(`focusIfOpen({persona:"yuri", sessionId:"s9"}, 2)`)와 새 창 시트에서 `yuri` 고르기 모두 창 1 `focus`만 부르고 `claimPersona`가 실패.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 창 관리자와 인격 잠금`

---

### Task 11: 대화 호스트(창 하나의 대화 ↔ IPC)

**Files:**
- Create: `src/gui/main/conversationHost.ts`
- Test: `test/gui-conversationHost.test.ts`

**Interfaces:**
- Consumes: `openConversation`·`Conversation`(Task 5), `MainToRenderer`·`WindowState`(Task 7), `personaDisplay`(Task 4), `createActionLineTracker`(`src/persona/actions.ts`), `parseInput`·`runCommand`(`src/commands.ts`), `readWorkspaceInfo`, `loadSessionList`
- Produces:
  ```ts
  export interface ConversationHostDeps {
    windowId: number; cwd: string; persona: string;
    services: AppServices; post(message: MainToRenderer): void;
    open: typeof openConversation;                       // 테스트 주입
    readWorkspace(): Promise<WorkspaceInfo>;
    showThinking(): boolean;
    /** 세션을 바꾸는 명령·시트 동작은 창 쪽(Task 12)이 처리 */
    actions: { newConversation(persona: string, inNewWindow: boolean): Promise<void>; openSession(id: string, inNewWindow: boolean): Promise<void>; openSessionSheet(): void };
  }
  export interface ConversationHost {
    start(resume?: string): Promise<void>;   // 열기 → beforeStart(phase "startup") → session.start(resume) (미리 연결, D7) → phase "empty"|"chat"
    ready(): void;                            // 화면이 다시 구독: window:state·persona·settings·기다리던 요청 다시 보내기, 세션이 있으면 기록으로 history 다시 보내기
    send(text: string, files: string[]): void;
    runCommand(line: string): Promise<void>;
    answerPermission(id: number, decision: PermissionDecision): void;
    answerQuestion(id: number, answers: UserQuestionAnswers | undefined): void;
    replaceSession(resume?: string): Promise<boolean>; // 같은 인격 새 대화·세션 열기
    close(): Promise<void>;                   // 남은 권한 → "deny", 질문 → undefined, conversation.close()
    readonly sessionId: string | undefined; readonly persona: string; readonly busy: boolean;
  }
  export function createConversationHost(deps: ConversationHostDeps): ConversationHost
  ```
  - prompter·asker는 요청마다 창 내 단조 증가 id를 붙여 `permission:request`·`question:request`를 보내고, 요청의 `signal`이 abort되면 `request:cancel`을 보내고 그 요청을 끝낸다. `askQuestions`(명령)는 `source: "command"`, `beforeStart`의 `ask`는 `"startup"`.
  - 세션 이벤트는 그대로 `session:event`로, 본 대화(`agentId` 없음) `text_delta`는 행동 줄 추적기에 넣어 바뀌면 `persona:display`.
  - `send`: 메시지 끝에 첨부 경로를 줄마다 붙여 `session.send`. 첫 입력이면 phase `"chat"`.
  - `runCommand`: `parseInput` → `/clear`는 `actions.newConversation(지금 인격, false)`, 인자 없는 `/resume`은 `actions.openSessionSheet()`, `/resume <id>`는 `actions.openSession(id, false)`, 그 밖은 `runCommand`(print → `command:print`, `askQuestions` → 질문 카드, `commandSignal`은 창 닫기로 abort).
  - `window:state`는 시작, `turn_result`, `permission_mode`, `model_reported`, phase 변경 때 보낸다(브랜치는 시작·`turn_result` 때 `readWorkspace`).
  - 인격 이름은 생성 때 정해지고 바뀌지 않는다(인격이 바뀌면 Task 12가 호스트를 새로 만든다).
  - 미리 연결(`session.start`)이 던지면 `notice`(warn) `연결하지 못했어요. 첫 메시지를 보낼 때 다시 연결합니다: <이유>`를 보내고 phase `"empty"`로 둔다. 그 상태의 첫 `send`는 `session.start()`를 다시 부른 뒤 보낸다(다시 실패하면 warn 알림, 입력은 보내지 않음).

- [x] **Step 1: 실패하는 테스트**(가짜 `open`이 가짜 세션·인격을 돌려줌)
  - 시작 순서: `beforeStart`가 끝나기 전에 `session.start`가 불리지 않고, phase가 `"startup"` → `"empty"`로 보내진다.
  - 권한 요청 → `permission:request` id 1, `answerPermission(1,"always")` → prompter가 `"always"`로 resolve; signal abort → `request:cancel` id 1.
  - Review Focus 3: 권한 요청·질문 요청이 떠 있는 채로 `close()` → 권한은 `"deny"`, 질문은 `undefined`로 끝나고 `conversation.close` 1회.
  - Review Focus 3: 요청이 떠 있을 때 `ready()` → 같은 id로 `permission:request` 다시 보냄, 세션이 있으면 `history` 이벤트를 다시 보냄.
  - 보내는 모든 메시지가 `structuredClone`을 통과(`signal` 없음).
  - `session.start`가 한 번 던짐 → warn 알림 + phase `"empty"`, 이어 `send("안녕", [])` → `start` 2회째 호출 뒤 `session.send("안녕")`.
  - `send("봐 줘", ["/a/b.png","/c.ts"])` → `session.send("봐 줘\n\n/a/b.png\n/c.ts")`.
  - `/clear` → `actions.newConversation(persona,false)`, `/resume` → `openSessionSheet`, `/resume abc` → `openSession("abc",false)`, `/cost` → `command:print`.
  - 본 대화 글 `"(고개를 끄덕인다)\n네"` → `persona:display.latestAction === "고개를 끄덕인다"`(추적기 규칙 그대로), 서브에이전트 글은 무시.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 대화 호스트(대화 ↔ IPC, 요청 id·취소·명령 라우팅)`

---

### Task 12: Electron main 조립(앱 수명·창·메뉴·프로젝트 열기)

**Files:**
- Create: `src/gui/main/projectOpen.ts`, `src/gui/main/menu.ts`, `src/gui/main/windows.ts`
- Modify: `src/gui/main/index.ts`
- Test: `test/gui-projectOpen.test.ts`, `test/gui-menu.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // projectOpen.ts (순수)
  export function choosePersona(params: { project?: { lastPersona?: string }; appLastPersona?: string; personas: string[] }): string | undefined
  // 프로젝트 마지막 → 앱 마지막 → 이름순 첫 인격, 목록에 없는 이름은 건너뜀
  // menu.ts (순수, 템플릿만 만듦)
  export interface MenuActions { newConversation(): void; newWindow(): void; openProject(): void; openSessions(): void;
    closeWindow(): void; togglePersonaPanel(): void; focusInput(): void; find(): void; toggleShowThinking(): void; zoom(dir: "in"|"out"|"reset"): void }
  export function buildMenuTemplate(params: { productName: string; showThinking: boolean; actions: MenuActions }): MenuItemConstructorOptions[]
  ```
  - 단축키(accelerator): 새 대화 `CmdOrCtrl+N`, 새 창 `Shift+CmdOrCtrl+N`, 프로젝트 열기 `CmdOrCtrl+O`, 이전 세션 `CmdOrCtrl+K`, 창 닫기 `CmdOrCtrl+W`, 종료 `CmdOrCtrl+Q`, 인격 패널 `CmdOrCtrl+B`, 찾기 `CmdOrCtrl+F`, 입력창 `CmdOrCtrl+L`, 글자 `CmdOrCtrl+Plus`·`CmdOrCtrl+-`·`CmdOrCtrl+0`. "보기 > 혼잣말 보이기"는 `type: "checkbox"`, `checked: showThinking`. ⌘,·⌥⌘B·⇧⌘M은 넣지 않는다. Esc·⇧Tab은 화면이 처리.
  - `index.ts`: `requestSingleInstanceLock`(실패면 `app.quit()`, `second-instance`면 앞 창 focus) → 로그인 셸 환경(Task 8, 실패는 시작 창 알림) → `readApiKey`(없으면 시작 창 phase `"error"` + 키 안내, `retryApiKey`로 다시) → `readUserConfig` → `createAppServices`(패키징이면 `claudeExecutablePath = join(process.resourcesPath, "app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude")`) → 시작 창.
  - IPC 핸들러: `ipcMain.handle("app:<이름>")`를 `INVOKE_CHANNELS`마다 등록하고 보낸 창(`event.sender`)의 호스트로 보낸다. 인자는 `unknown`으로 받아 좁힌다.
  - 프로젝트 열기: 폴더(`dialog.showOpenDialog` 또는 경로) → `choosePersona` → `focusIfOpen` → 대화 창 만들기(`claimPersona`) → `touchRecentProject` → 시작 창 닫기 → `host.start()`.
  - 새 대화·세션 열기(창 동작): 같은 인격이면 `host.replaceSession(id?)`, 다른 인격이면 잠금 확인 → 지금 호스트 `close` → 새 호스트(`resume`) → `claimPersona`. 새 창이면 새 대화 창. 턴 중 확인은 화면이 먼저 묻는다(Task 18).
  - 창 닫기: 호스트 `close` → `remove`; 남은 대화 창이 없으면 시작 창. 종료: 모든 호스트 `close` → 옮기기 중이면 `MIGRATING_BEFORE_EXIT_MESSAGE` 대화 상자 후 `migration.done`을 기다림.
  - 화면이 죽음(`render-process-gone`): `webContents.reload()` → 화면이 `ready()`를 부르면 호스트가 복구(Task 11).
  - 메뉴의 이전 세션·새 대화·새 창·찾기·입력창·인격 패널 항목은 앞 창에 `ui:open`(target `sessionSheet`·`newConversation`·`newWindow`·`find`·`focusInput`·`togglePersonaPanel`)을 보낸다. 글자 크기는 main이 `webContents.setZoomLevel`로. 찾기는 `findInPage`·`stopFindInPage` 핸들러가 `webContents.findInPage`·`stopFindInPage("clearSelection")`를 부르고 `found-in-page` 결과를 `find:result`로 보낸다.
  - `setPanels` → 앱 상태 `panels` 갱신.
  - `showThinking` 토글: `writeUserConfig({ showThinking })` → 모든 창에 `settings:changed`, 메뉴 다시 만들기.
  - 알림 채널(`services.notices`)은 모든 창에 `notice`로.

- [x] **Step 1: 실패하는 테스트**
  - `choosePersona({ project:{lastPersona:"mio"}, appLastPersona:"yuri", personas:["mio","yuri"] })` → `"mio"`; 프로젝트 인격이 목록에 없으면 `"yuri"`; 둘 다 없으면 `"a"`(`["b","a"]`의 이름순 첫); 빈 목록 → undefined.
  - 메뉴 동작 → `ui:open` 전달 도우미(`menuActionToMessage`)가 각 동작의 target을 정확히 돌려준다.
  - `buildMenuTemplate`: 모든 항목의 accelerator 집합이 위 목록과 정확히 같다(⌘,·⌥⌘B·⇧⌘M 없음); "혼잣말 보이기" 항목이 checkbox이고 `checked`가 인자와 같으며 클릭하면 `toggleShowThinking` 1회.
  - IPC 인자 좁히기 도우미(`index.ts`에서 export한 `parseSendArgs(args: unknown[])` 등)가 잘못된 타입을 거부한다.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현(`windows.ts`가 `BrowserWindow`를 Global Constraints 보안 옵션으로 만들고 창 크기·위치를 앱 상태에 저장)
- [x] **Step 4:** `npx vitest run` → PASS, `npm run typecheck`, `npm run gui:build` 성공
- [x] **Step 5: Commit** — `feat: GUI main 조립(창·메뉴·프로젝트 열기·종료)`

---

### Task 13: 대화 상태 리듀서

**Files:**
- Create: `src/gui/renderer/chat/state.ts`
- Test: `test/gui-chat-state.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ChatItem =
    | { kind: "user"; id: string; text: string }
    | { kind: "persona"; id: string; blocks: PersonaBlock[]; streaming: boolean }
    | { kind: "subagent"; agentId: string; description: string; depth: number; status: "running" | "done" | "failed" }
    | { kind: "todo"; done: number; total: number }
    | { kind: "compact"; preTokens: number; postTokens?: number }
    | { kind: "warning"; id: string; text: string; retryText?: string }
    | { kind: "print"; id: string; text: string }
    | { kind: "notice"; id: string; text: string; level: "info" | "warn" }
    | { kind: "questionCancelled"; id: string }
    | { kind: "historyDivider" };
  export type PersonaBlock =
    | { kind: "text"; text: string }
    | { kind: "monologue"; text: string; done: boolean }
    | { kind: "tools"; tools: ToolView[] };   // 이어진 도구를 한 묶음으로
  export interface ToolView { toolUseId: string; name: string; summary: string; input: Record<string, unknown>; status: "running" | "ok" | "error"; result?: string }
  export interface ChatState { items: ChatItem[]; progress?: { startedAt: number; tokens: number; compacting: boolean }; lastInput?: string; sessionId?: string }
  export function initialChatState(): ChatState
  export function reduceChat(state: ChatState, action: ChatAction, now: number): ChatState
  export type ChatAction =
    | { type: "event"; event: HarnessEvent } | { type: "print"; text: string }
    | { type: "notice"; text: string; level: "info" | "warn" } | { type: "questionCancelled" }
    | { type: "userSent"; text: string };
  export function groupLabel(tools: ToolView[]): string | undefined  // 읽기·검색만 2개 이상이면 "파일 5개 읽음" 등
  ```
  - `thinking_delta`(본 대화) → 지금 persona 항목의 마지막 블록이 끝나지 않은 monologue면 이어 붙이고 아니면 새 monologue. `text_delta`·`tool_start`가 오면 앞 monologue를 `done: true`. 서브에이전트(`agentId`) 글·생각·도구는 무시하고 `agent_start`·`agent_end`만 subagent 항목으로.
  - `tool_end`의 결과는 `resultText ?? summary`를 `TOOL_RESULT_MAX_CHARS`자로 자른다.
  - `turn_result` isError·`error`·`compact_failed` → warning(`turn_result`면 `retryText = lastInput`). `history` → `isVisibleEntry`로 거른 항목을 같은 모양으로 바꾸고 마지막 100줄 범위로 자른 뒤 `historyDivider`.
  - `input`(source human) 이벤트는 그리지 않는다(`userSent`가 이미 그림). `source: "injected"`도 그리지 않는다.

- [x] **Step 1: 실패하는 테스트** — 생각 → 글 순서에서 monologue `done` 전환과 블록 순서; 생각·글·도구·생각 섞인 턴의 블록 배열 정확히; Read 3개 연속 → 한 `tools` 블록이고 `groupLabel` `"파일 3개 읽음"`, Read·Grep 섞임 → `"파일 2개 읽음, 검색 1번"`; Edit 하나면 `groupLabel` undefined; 결과 5,000자 → 4,000자; `agent_start`(parent 있음) depth 1; isError `turn_result` → warning `retryText` = 마지막 보낸 글; `compact_done` → compact 항목; `history`가 `agentId` 항목을 빼고 끝에 `historyDivider`; `todo_update` 3개 중 1개 done → `{done:1,total:3}`; `token_usage` → `progress.tokens` 갱신, `turn_result` → `progress` 없음.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현(불변 갱신)
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 대화 상태 리듀서(혼잣말·도구 묶기·서브에이전트)`

---

### Task 14: 마크다운과 대화 항목 그리기

**Files:**
- Create: `src/gui/renderer/markdown/closeOpen.ts`, `src/gui/renderer/markdown/Markdown.tsx`, `src/gui/renderer/chat/Message.tsx`, `src/gui/renderer/chat/Monologue.tsx`, `src/gui/renderer/chat/ToolLine.tsx`, `src/gui/renderer/chat/DiffView.tsx`, `src/gui/renderer/messages.ts`
- Test: `test/gui-markdown.test.ts`, `test/gui-chat-items.test.tsx`

**Interfaces:**
- Produces:
  - `closeOpenMarkdown(text: string): string` — 닫히지 않은 ``` 또는 ~~~ 코드 블록이면 끝에 같은 울타리를 더한다. 표 머리 줄(`|…|`) 다음 줄이 아직 없거나 구분 줄이 덜 쓰였으면 그 머리 줄을 표가 아닌 문단으로 그리게 앞에 `​`를 붙인다.
  - `<Markdown text streaming />`: react-markdown + remark-gfm + rehype-highlight, `streaming`이면 `closeOpenMarkdown`을 먼저. 링크는 클릭 시 `window.app`을 거치지 않고 `<a target="_blank">`(main의 `setWindowOpenHandler`가 `shell.openExternal`로 보냄). 코드 블록마다 복사 버튼(`navigator.clipboard.writeText`).
  - 행동 줄 `(…)` 줄은 인격 색 기울임(`style.color = persona.color`).
  - `<Monologue text done showThinking />`: `showThinking`이 거짓이면 null. 안 끝났으면 마지막 문장 한 줄(문장 끝 `.?!。…` 또는 줄바꿈 기준)만, 끝났으면 마지막 문장 한 줄 + 누르면 전체. 클래스 `monologue`(옅은 색·기울임·작은 글씨), 라벨 글 없음.
  - `<ToolLine tools />`: 한 줄(이름, `summarizeToolInput` 대상, ✓/✗, Edit·Write는 `+N −M`), 누르면 입력·결과 펼침, Edit·Write면 `<DiffView>`(Task 1 `editDiff`).
  - `messages.ts`: `export const M = { … } as const`(이 plan의 모든 GUI 문구 키), `export function t(key: keyof typeof M, vars?: Record<string, string | number>): string`.
- [x] **Step 1: 실패하는 테스트**
  - Review Focus 4: `closeOpenMarkdown("a\n```ts\nconst x")` → 끝이 `"\n```"`; 이미 닫힌 블록은 그대로; `~~~`도; 코드 블록 안의 `|a|b|`는 건드리지 않음; `"|a|b|"` 한 줄만 → 표로 그려지지 않는다(렌더 결과에 `table` 없음); `"|a|b|\n|-|-|\n|1|2|"` → `table` 있음.
  - `Monologue`: 받는 중 `"첫 문장. 둘째 문장"` → 보이는 글 `"둘째 문장"`; done 후 클릭 → 전체; `showThinking=false` → 아무것도 없음; 화면에 "생각" 같은 라벨 글이 없다.
  - `ToolLine`: 실패 도구에 `error` 클래스; 묶음 라벨 표시; Edit 펼침에 diff 줄.
  - 행동 줄이 인격 색으로 그려진다.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** react-markdown·remark-gfm·rehype-highlight를 설치(Context7로 react-markdown 플러그인 사용법 확인) 후 구현. 스타일은 `src/gui/renderer/styles.css` 하나.
- [x] **Step 4:** → PASS, gui 경계 시험 PASS
- [x] **Step 5: Commit** — `feat: GUI 마크다운·혼잣말·도구 줄 그리기`

---

### Task 15: 입력창

**Files:**
- Create: `src/gui/renderer/input/InputBox.tsx`, `src/gui/renderer/input/history.ts`, `src/gui/renderer/input/slash.ts`
- Test: `test/gui-input.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export interface InputBoxProps {
    busy: boolean; locked: boolean; hint?: "question" | "permission" | "plan";
    queued?: string;
    onSubmit(text: string, files: string[]): void;   // busy면 부모가 대기 메시지로 들고 있음
    onEditQueued(text: string | undefined): void;    // undefined = 대기 취소
    onInterrupt(): void; history: string[]; commands: { name: string; description: string }[];
    pathForFile(file: File): string;
  }
  export function historyNavigator(entries: string[]): { up(current: string): string | undefined; down(current: string): string | undefined; reset(): void }
  export function slashSuggestions(text: string, commands: { name: string; description: string }[]): { name: string; description: string }[]
  export function isImagePath(path: string): boolean  // png jpg jpeg gif webp heic (대소문자 무시)
  ```
  명령 목록은 `HELP_TEXT`에서 만들지 않고 `src/gui/renderer/input/slash.ts`의 상수 목록(`cost`·`model`·`mode`·`clear`·`compact`·`resume`·`help`·`persona-create`·`condition`·`condition-create`·`relationship`·`growth`·`import`·`permissions`·`trust`, 설명은 `HELP_TEXT`와 같은 뜻의 한 줄)을 쓴다.

- [x] **Step 1: 실패하는 테스트**
  - Review Focus 1: `compositionstart` 뒤 `keydown Enter (isComposing: true)` → `onSubmit` 안 불림; `compositionend` 직후 같은 틱의 Enter(`keyCode 229`) → 안 불림; 그 뒤 Enter → 1회.
  - Shift+Enter → 줄바꿈, Enter → `onSubmit(text, [])`, 빈 글 → 안 불림.
  - 첫 줄 커서에서 ↑ → 이전 기록, 마지막 줄에서 ↓ → 다음; 여러 줄 중간에서 ↑ → 커서 이동만.
  - `/re` → `relationship`·`resume` 제안, Tab·Enter로 고르면 `/resume `.
  - busy일 때 보냄 → `onSubmit` 호출되고 부모가 준 `queued`가 "대기 중" 칩으로 보이며 ✕ → `onEditQueued(undefined)`; busy면 보내기 버튼 대신 ■, Esc → `onInterrupt`.
  - 파일 끌어 놓기 → 칩(파일 이름), `/x/a.png`는 이미지 칩 문구 `t("imageNotYet")`이고 `onSubmit`의 files에 없다.
  - `hint="question"` → 입력창 위 `t("answerToQuestion")`("질문에 대한 답으로 보내집니다"), `permission` → "거절하고 지시로 보내집니다", `plan` → "거절하고 계획 수정 요청으로 보내집니다"; `locked` → 입력 비활성.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현(`<textarea>`, 자동 높이)
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 입력창(IME·기록·자동 완성·대기·첨부)`

---

### Task 16: 질문·권한·계획 카드

**Files:**
- Create: `src/gui/renderer/cards/QuestionCard.tsx`, `src/gui/renderer/cards/PermissionCard.tsx`, `src/gui/renderer/cards/PlanCard.tsx`, `src/gui/renderer/cards/queue.ts`
- Test: `test/gui-cards.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export function createRequestQueue(): { /* 순수 */ }
  export interface PendingRequest { id: number; kind: "permission" | "plan" | "question"; request: PermissionCardRequest | QuestionCardRequest }
  export function reduceRequests(list: PendingRequest[], action: { type: "add"; item: PendingRequest } | { type: "remove"; id: number }): PendingRequest[]
  // 권한 요청에 plan 필드가 있으면 kind "plan"
  export interface QuestionCardProps { request: QuestionCardRequest; position: { index: number; total: number }; variant: "card" | "sheet"; onAnswer(answers: UserQuestionAnswers | undefined): void; typedAnswer?: string }
  export interface PermissionCardProps { request: PermissionCardRequest; position: { index: number; total: number }; onDecide(decision: PermissionDecision): void }
  export interface PlanCardProps { request: PermissionCardRequest; onDecide(decision: PermissionDecision): void }
  ```
  - 질문: 여러 질문은 카드 안에서 하나씩, 숫자 키 1..n 선택(단일 선택이면 바로 다음), 여러 개 고르기는 체크 후 "확인", 뒤로 버튼, Esc → `onAnswer(undefined)`. 답은 `질문 문장 → label`(여러 개는 `", "`로 이음), 직접 쓴 답(`typedAnswer`, 입력창에서 옴)은 지금 질문의 답이 되고 다음 질문으로.
  - 권한: 1 허용 `"allow"`, 2 항상 허용 `"always"`(없으면 숨기고 2는 거절), 3 거절 `"deny"`; `alwaysAllow.label`을 버튼 옆에; `askReason` 줄; "자세히" → Bash는 `input.command` 전문, Edit·Write는 `DiffView`, 그 밖은 `JSON.stringify(input, null, 2)`.
  - 계획: 처음 8줄을 `Markdown`으로, "펼치기" → 전체; 1 `"allow"`, 2 `"allowAcceptEdits"`, 3 `"deny"`.
  - 입력창에서 보낸 말(부모가 처리): 권한·계획 카드면 부모가 `onDecide("deny")` 후 그 말을 다음 입력으로 보낸다(Task 19).
- [x] **Step 1: 실패하는 테스트** — 질문 3개의 진행 "1/3"·뒤로·숫자 키·여러 개 고르기 `"A, C"`·Esc undefined·`typedAnswer`가 지금 질문 답; 권한 1·2·3 결정, `alwaysAllow` 없음 → 버튼 2개이고 키 2가 거절, `askReason` 표시, Bash 자세히가 명령 전문; 계획 9줄 이상이면 8줄만 보이고 펼치기 후 전체, 키 2 → `"allowAcceptEdits"`; `reduceRequests` add·remove 순서 유지.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 질문·권한·계획 카드`

---

### Task 17: 인격 패널과 상태 줄

**Files:**
- Create: `src/gui/renderer/chat/PersonaPanel.tsx`, `src/gui/renderer/chat/StatusBar.tsx`
- Test: `test/gui-panel-status.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export interface PersonaPanelProps { display: PersonaDisplay; monologueLine?: string; collapsed: boolean; width: number; onResize(width: number): void; onToggle(): void }
  export interface StatusBarProps { state: WindowState; onSetMode(mode: PermissionMode): void; onSetModel(model: string): void; listModels(): Promise<ModelOption[]> }
  export function nextCycleMode(mode: PermissionMode): PermissionMode   // CYCLE_PERMISSION_MODES 순환, bypass면 default
  ```
  - 패널: 얼굴(`display.face`), 표시 이름, 최근 행동 줄, `monologueLine`이 있고 `showThinking`이면 말풍선, 귀퉁이 음량(🔇, `aria-disabled`, title `t("voiceNotReady")` = "음성은 준비 중이에요"). 접힘이면 대화 영역 왼쪽 위 작은 고정 초상화(얼굴+이름 첫 글자), 두 번 누르면 펼침. 폭 끌기 최소 200·최대 480.
  - 상태 줄: 왼쪽 `cwdLabel`·브랜치, 오른쪽 모델·모드·비용(`$0.00` 형식, title에 전체 누적). 모드 클릭 → `PERMISSION_MODES`에서 `bypass`를 뺀 목록(이름·설명). `mode === "bypass"`면 루트에 `warning` 클래스. 좁으면 디렉터리부터 자름(CSS `text-overflow` + 우선순위).
- [x] **Step 1: 실패하는 테스트** — 패널에 수치·막대 글이 없다(숫자 정규식 `/\d+/`가 이름 외에 없음); 음량 title; 말풍선 표시·숨김; `nextCycleMode` `default→acceptEdits→plan→auto→default`, `bypass→default`; 모드 목록에 `bypass` 없음; bypass면 `warning` 클래스; 비용 `0.1234` → `"$0.12"`.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 인격 패널(자리 표시·혼잣말 말풍선)과 상태 줄`

---

### Task 18: 시트와 빈 대화 화면

**Files:**
- Create: `src/gui/renderer/sheets/PersonaSheet.tsx`, `src/gui/renderer/sheets/SessionSheet.tsx`, `src/gui/renderer/sheets/ConfirmStop.tsx`, `src/gui/renderer/sheets/CompactPopover.tsx`, `src/gui/renderer/chat/EmptyScreen.tsx`
- Test: `test/gui-sheets.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export interface PersonaSheetProps { mode: "here" | "newWindow"; current: string; personas: PersonaCard[]; onPick(name: string): void; onCreate(): void; onClose(): void }
  export function defaultPick(mode: "here" | "newWindow", current: string, personas: PersonaCard[]): string | undefined
  // here: current. newWindow: openInWindow 없는 것 중 목록 순서 첫(목록은 main이 최근 사용순으로 줌), 없으면 undefined
  export interface SessionSheetProps { sessions: SessionCard[]; personas: PersonaCard[]; migrating: boolean; onOpen(id: string, inNewWindow: boolean): void; onClose(): void }
  export function filterSessions(sessions: SessionCard[], query: string, persona?: string): SessionCard[] // 제목 부분 일치(대소문자 무시)
  export interface EmptyScreenProps { sessions: SessionCard[]; migrating: boolean; onOpen(id: string): void; onShowAll(): void; onNewConversation(): void; onCreatePersona(): void }
  ```
  - 다른 창에서 열린 카드·세션(`openInWindow`)은 "다른 창에서 대화 중" 배지, 고르면 그대로 `onPick`/`onOpen`(main이 그 창으로 옮김).
  - newWindow 모드에서 모두 열려 있으면 `t("allPersonasBusy")` + 새 인격 만들기.
  - 이어갈 수 없는 세션은 흐림 + `reason`, 열지 않음. 옮기기 중이면 위에 "이전 대화를 옮기는 중이에요".
  - 세션 시트 키: ↑/↓, Enter 열기, ⌘Enter 새 창(그 세션 인격이 열려 있으면 열기와 같음), Esc 닫기.
  - 빈 화면: 최근 8개, 없으면 "이 프로젝트의 첫 대화예요", 버튼 "새 대화…"·"새 인격 만들기".
  - `ConfirmStop`: "지금 응답을 멈추고 시작할까요?"(멈추고 시작 / 취소).
  - 압축 팝오버: 지시 입력(선택) + 압축, `busy`면 비활성과 "응답이 끝난 뒤에 압축할 수 있어요".
- [x] **Step 1: 실패하는 테스트** — `defaultPick` 세 경우; 모두 열림 문구; `filterSessions` 검색·인격 필터; 이어갈 수 없는 항목 클릭 → `onOpen` 안 불림; ⌘Enter → `onOpen(id,true)`; 빈 화면 9개 받으면 8개만, 0개면 첫 대화 문구; 옮기기 문구; 압축 busy 비활성.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 인격·세션 시트, 빈 대화 화면, 압축 팝오버`

---

### Task 19: 대화 창 조립

**Files:**
- Create: `src/gui/renderer/chat/ChatWindow.tsx`, `src/gui/renderer/chat/useAutoScroll.ts`, `src/gui/renderer/chat/ChatView.tsx`
- Modify: `src/gui/renderer/main.tsx`(창 종류에 따라 시작 창·대화 창, 쿼리 `?kind=chat|start`)
- Test: `test/gui-chatWindow.test.tsx`

**Interfaces:**
- Consumes: Task 13~18의 컴포넌트와 리듀서, `AppApi`(가짜를 `window.app`에)
- Produces: `<ChatWindow api={AppApi} />`
  - 마운트 시 `api.on` 구독 → `api.ready()`. `session:event` 등은 `reduceChat`, 요청은 `reduceRequests`, `window:state`·`persona:display`·`settings:changed`는 상태로.
  - 입력: 카드가 없고 busy가 아니면 `api.send`; busy면 대기 메시지 하나로 들고 있다가 `turn_result`를 받으면 보낸다; 질문 카드면 그 질문의 직접 쓴 답; 권한·계획 카드면 `answerPermission(id,"deny")` 후 글을 다음 입력으로 `api.send`. `/`로 시작하면 `api.runCommand`. 보낸 글은 `appendHistory`.
  - 키: Esc는 카드·시트가 없으면 `api.interrupt`, ⇧Tab은 `nextCycleMode`, ⌘L 입력 포커스(main 메뉴가 `ui:open` 대신 `webContents`에 포커스 신호를 보내도 됨 — 메뉴 동작은 `ui:open` 채널로 통일).
  - `ui:open` → 해당 시트·팝오버 열기. 새 대화·세션 열기 때 `state.busy`면 `ConfirmStop` 먼저(멈추고 시작이면 `interrupt` 후 진행).
  - 위 메뉴 줄 버튼(새 대화·이전 세션·압축), 왼쪽 패널, 가운데 대화(`useAutoScroll`: 바닥에서 40px 안이면 따라감, 아니면 "새 응답 ↓"), 아래 카드·입력창, 상태 줄. phase `"startup"`이면 질문 카드를 시트 variant로, 입력창 잠금. phase `"error"`면 오류 문구 + "다른 인격으로 열기"(인격 시트). phase `"empty"`면 빈 화면(`listSessions`).
  - 혼잣말 말풍선 줄: 마지막 persona 항목의 끝나지 않은 monologue의 마지막 문장.
  - 패널 폭·접힘이 바뀌면 `api.setPanels`(끌기는 놓을 때 한 번). `ui:open togglePersonaPanel`·`focusInput`·`find`(찾기 줄: 입력·이전·다음·`find:result` 개수, Esc로 닫으며 `stopFindInPage`)를 처리한다.
  - 빈 화면·오류 화면의 "새 인격 만들기": 그때의 `listPersonas()` 이름을 기억하고 `runCommand("/persona-create")`, 명령이 끝난 뒤 새로 생긴 이름이 하나면 `newConversation(그 이름, false)`.
- [x] **Step 1: 실패하는 테스트**(가짜 `AppApi`가 메시지를 흘려 넣음)
  - `ready` 1회 호출; `session:event` 글 → 대화에 보임.
  - busy 중 보낸 글은 `send`가 안 불리고, `turn_result` 이벤트 뒤 `send` 1회.
  - 권한 카드가 떠 있을 때 입력 "대신 테스트만" → `answerPermission(id,"deny")` 다음 `send("대신 테스트만", [])` 순서.
  - 질문 카드 + 입력 "직접 답" → `answerQuestion(id, {질문: "직접 답"})`.
  - `request:cancel` → 카드 사라짐, 질문이었으면 "질문이 취소됐어요" 항목.
  - Esc(카드 없음) → `interrupt`; ⇧Tab(`default`) → `setMode("acceptEdits")`.
  - `settings:changed { showThinking:false }` → 혼잣말 블록·말풍선 사라짐, true로 다시 → 보임.
  - `ui:open newConversation` + busy → ConfirmStop이 먼저 뜬다.
  - 패널 접기(`ui:open togglePersonaPanel`) → `setPanels({…, personaCollapsed: true})` 1회.
  - "새 인격 만들기": `listPersonas`가 `["a"]` → 명령 뒤 `["a","b"]`면 `newConversation("b", false)`.
  - `ui:open find` → 찾기 줄, 입력 "x" Enter → `findInPage("x", true)`, Esc → `stopFindInPage`.
  - 위로 스크롤한 상태에서 새 글 → "새 응답 ↓" 보임.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 대화 창 조립(카드·대기 입력·단축키·자동 스크롤)`

---

### Task 20: 시작 창

**Files:**
- Create: `src/gui/renderer/start/StartWindow.tsx`
- Test: `test/gui-startWindow.test.tsx`

**Interfaces:**
- Produces: `<StartWindow api={AppApi} />` — `window:state.phase`로 화면을 고른다.
  - 보통: 최근 프로젝트(`label`, `~` 경로, 시각, 마지막 인격), 항목 메뉴 "목록에서 빼기" → `removeRecentProject`, `missing`이면 흐림 + 고르면 "폴더를 찾을 수 없어요"; "폴더 열기…" → `openProject()`; 폴더 끌어 놓기 → `openProject(pathForFile(file))`.
  - 인격 없음(main이 `notice` 대신 `window:state.phase === "empty"`와 `listPersonas()` 빈 목록으로 판단): "함께할 인격을 먼저 만들어요" + "만들기" → `runCommand("/persona-create")`; 질문은 `question:request`(source `command`)를 카드로 그리고, `command:print`는 아래 글로.
  - API 키 없음(phase `"error"`, `errorMessage`): 키체인 등록 안내 문구(`security add-generic-password -s anthropic-api …` 형식의 명령 예시, 키 값 자리는 `<키>`) + "다시 확인" → `retryApiKey`.
- [x] **Step 1: 실패하는 테스트** — 최근 목록 렌더·빼기 호출; missing 클릭 → 문구, `openProject` 안 불림; 끌어 놓기 → `openProject("/p")`; 인격 없음 → 만들기 버튼 → `runCommand("/persona-create")`, 질문 카드 표시; 키 없음 → 안내와 "다시 확인" → `retryApiKey`, 화면 글에 키처럼 보이는 값(`sk-ant-`)이 없다.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현. main 쪽(Task 12의 시작 창 IPC)에서 시작 창 전용 대화 호스트 없이 `/persona-create`를 돌리는 작은 핸들러(`createPersona` + 질문 id 다리, Task 11의 요청 다리 도우미를 재사용)를 함께 더한다.
- [x] **Step 4:** → PASS
- [x] **Step 5: Commit** — `feat: GUI 시작 창(최근 프로젝트·인격 만들기·키 안내)`

---

### Task 21: 패키징과 승격

**Files:**
- Create: `electron-builder.config.mjs`
- Modify: `package.json`(`gui:package`), `scripts/promote.sh`, `scripts/rollback.sh`
- Test: `test/gui-packaging.test.ts`

**Interfaces:**
- Produces:
  - `electron-builder.config.mjs`: `productName`은 `package.json`에서 읽음, `directories.output: "release"`, `files: ["out/**", "package.json", "node_modules/**"]`(Context7로 electron-builder 문서 확인 후 확정), `asarUnpack: ["node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/**"]`, `mac.target: "dir"`, 서명 없음(`identity: null`).
  - `gui:package` = `npm run gui:build && electron-builder --config electron-builder.config.mjs`.
  - `promote.sh`: 기존 단계 뒤 안정판 worktree에서 `npm run gui:package` → `release/mac-arm64/<productName>.app`을 `~/Applications/<productName>.app`으로 바꿔 둔다(기존 것을 지우고 복사). 실패하면 "앱(.app)을 만들지 못했습니다. 터미널 안정판은 승격됐습니다"를 stderr로, 종료 코드는 0. `rollback.sh`도 되돌린 태그로 같은 단계.
- [x] **Step 1: 실패하는 테스트** — 설정 파일을 import해 `asarUnpack`에 SDK 실행 파일 패키지가 있고 `productName`이 `package.json`과 같다; `promote.sh`·`rollback.sh` 소스에 `gui:package`와 `~/Applications` 대상이 있고 실패 문구가 위와 같다.
- [x] **Step 2:** → FAIL
- [x] **Step 3:** 구현. `npm run gui:package`를 한 번 돌려 `.app`이 만들어지는지 본다(앱을 실행하지는 않는다).
- [x] **Step 4:** `npx vitest run` → PASS
- [x] **Step 5: Commit** — `feat: GUI 패키징과 승격·되돌리기에 .app 만들기`

---

### Task 22: 문서

**Files:**
- Modify: `README.md`, `CLAUDE.md`, `docs/architecture/boundary-inventory.md`, `docs/suberpowers/notes/probe-results.md`, `docs/roadmap.md`, 이 plan

- [x] **Step 1:** README: GUI 실행(`npm run gui:dev`), 패키징(`npm run gui:package`), 승격이 `.app`도 만든다는 것, 혼잣말과 "보기 > 혼잣말 보이기", 3a 한계(이미지 입력·보조 패널·관리 창은 다음 단계).
- [x] **Step 2:** CLAUDE.md 구조 표: `src/app/`(services·conversation), `src/gui/main/`·`preload/`·`renderer/`·`shared/` 행, `src/historyFilter.ts`·`src/diffModel.ts`·`src/persona/face.ts`·`src/persona/display.ts` 행, 명령 목록에 `gui:dev`·`gui:build`·`gui:package`, 규칙에 화면 import 경계.
- [x] **Step 3:** `boundary-inventory.md`: 화면(renderer) import 경계와 IPC 계약 위치.
- [x] **Step 4:** `probe-results.md` "spec 3a 사용자 확인" 체크리스트: Dock 실행·로그인 셸 PATH(Bash·훅·MCP), 패키징 앱에서 SDK 연결(probe 2), 시작 창·프로젝트 열기·처음 여는 프로젝트 시트, 같은 인격 두 창 막기, 혼잣말 표시·끄기, 권한·계획·질문 카드, 한글 입력, ⌘N·⇧⌘N·⌘K·압축, 창 닫기·종료(옮기기 대기), 화면 다시 불러오기 복구.
- [x] **Step 5:** roadmap 1단계에 3a 완료(실제 실행 확인은 남음) 표시, plan 체크박스 `[x]`.
- [x] **Step 6:** `npx vitest run`, `npm run typecheck`, `npm run build`, `npm run gui:build` 모두 통과 확인.
- [x] **Step 7: Commit** — `docs: GUI 뼈대와 대화 창 문서·확인 목록`
