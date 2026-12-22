# 이어가기·인수인계·이미지 입력 (spec 3b-2) Implementation Plan

> **agentic worker에게:** REQUIRED SUB-SKILL: 이 plan을 task 단위로 구현하려면 suberpower:subagent-driven-development 또는 suberpower:executing-plans를 사용하세요. Step은 추적을 위해 checkbox(`- [x]`) 문법을 사용합니다.

**Goal:** GUI에서 같은 인격 이어받기(숨은 요약 턴), 다른 인격에게 보이는 인수인계, 이전 세션을 다른 인격과 이어가기, 이미지 입력을 넣고, 세션 교체 중 입력이 옛 연결로 가는 문제를 고친다.

**Architecture:** 하네스에는 범용 부품만 더한다. 입력에 그림·종류 tag를 싣고, 앱이 넣는 턴 하나를 돌려 응답 글을 받으며(`runInjectedTurn`), 이어받은 글(`CarryOver`)로 세션을 시작한다. 흐름은 GUI main의 `carryFlow.ts`(Electron 모름)가 조립하고, 이미지 준비는 `attachments.ts`(코덱 주입)가 한다. 화면은 새 IPC 메시지로 카드·구분선·진행 줄·첨부 칩을 그린다.

**Tech Stack:** TypeScript, Electron(main만, `nativeImage`), React 19, vitest, Claude Agent SDK(실행기만).

**Spec:** `docs/suberpowers/specs/2026-12-22-gui-handoff-image-design.md`

## Global Constraints

- `any` 금지. `unknown`에서 좁힌다.
- TDD: 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다.
- 자동 테스트에서 실제 API·실제 Electron을 쓰지 않는다. 실행기는 가짜, Electron 객체·이미지 코덱은 가짜로 넣는다.
- API 키를 출력하거나 파일·로그에 남기지 않는다.
- 하네스(`src/harness/**`)는 persona·SDK·Electron을 import하지 않는다(`test/harness-boundary.test.ts`).
- GUI main에서 Electron을 아는 파일은 `src/gui/main/index.ts`·`windows.ts`뿐이다.
- 화면(`src/gui/renderer/**`)은 `node:`·`electron`·SDK를 import하지 않고, 다른 `src` 모듈은 `import type`이거나 순수 모듈 목록만 쓴다(`test/gui-boundary.test.ts`). 이 plan은 `src/harness/carryOver.ts`를 그 목록에 더한다.
- 화면 문구는 `src/gui/renderer/messages.ts` 한 곳에 키로 둔다. 사용자에게 보이는 문구는 한국어.
- GUI 색은 `--c-*` 변수로만(`test/gui/renderer/styleColors.test.ts`). 새 요소는 유자 F 스타일(면·1px 헤어라인)로 시안 없이 만든다.
- 이미지 제한(spec D11): png·jpeg·gif·webp, 원본 20MB(20 × 1024 × 1024 바이트) 이하, 한 메시지 5장, 긴 변 1568px 초과면 줄임, 저장 파일 3.75MB(3,932,160 바이트) 초과면 JPEG 품질 80, 그래도 초과면 거절. 썸네일은 긴 변 160px png data URL.
- 첨부 저장 위치: `<configDir>/attachments/<YYYY-MM>/<sha256 앞 16자>.<png|jpg>`, 임시 파일 → rename, 지우지 않음.
- 도구 막기 사유 문구: "이 요청에서는 도구를 쓰지 않습니다. 글로만 답해 주세요"
- commit 메시지 끝 두 줄:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01KrC1eUZub3BS4szunhHKWX`
- 명령: `npm test`, `npm run typecheck`. 각 task는 끝에 둘 다 통과해야 한다.

## Review Focus

1. 글 없이 그림만 보낸 입력: SDK 메시지에 빈 text 블록을 넣지 않는다(API가 빈 text 블록을 거절한다). 그림 블록만 보낸다. → Task 6
2. 이름 끝 받침: "유리가 남긴 글"·"민준이 남긴 글"처럼 조사를 고른다. 영문·숫자로 끝나면 "이(가)"가 아니라 "가"로 둔다(받침 판정은 한글 음절만). → Task 1(`subjectParticle`), Task 13
3. 붙여넣은 클립보드 그림에는 파일 이름이 없다: 칩 이름은 "붙여넣은 그림". 같은 그림을 두 번 붙여도 파일은 하나, 칩은 둘. → Task 8, Task 15
4. 숨은 요약 턴 중 Esc: interrupt가 실패 시트로 이어지고, 이 턴의 도구·글 이벤트가 화면에 새지 않는다(턴이 끝난 뒤 오는 늦은 이벤트 포함, 다음 턴부터 다시 보냄). → Task 10
5. 인수인계 도중 창을 닫음: 예약이 풀려 다른 창이 그 인격을 열 수 있다. → Task 7, Task 11

---

## 파일 구조

| 파일 | 책임 | Task |
|---|---|---|
| `src/harness/runner.ts` | `UserInput`에 `images?`·`tag?`, `InputImage`·`InjectedTag` | 1 |
| `src/harness/carryOver.ts` (새) | `CarryOver` 타입, `carryOverSection`, `subjectParticle`, `parseCarryOver` (순수) | 1 |
| `src/harness/record/types.ts` | 머리 `carryOver?`, user `images?`·`tag?`, `handoff_out` 항목 | 1 |
| `src/harness/events.ts` | `input` 이벤트 `images?`, `carry_over` 이벤트 | 1 |
| `src/historyFilter.ts` | `visibleEntries(entries)` | 2 |
| `src/persona/memory/segment.ts`, `src/sessionHistory.ts` | `visibleEntries` 사용, 터미널 줄 | 2 |
| `src/harness/session.ts` | 그림 입력, D12, `recordHandoffOut`, `runInjectedTurn`, `CarryOver` 시작 | 3·4·5 |
| `src/runner/claudeSdk/runner.ts` | 그림 블록 | 6 |
| `src/app/carryPrompts.ts` (새) | 요청 글 세 개 | 7 |
| `src/gui/main/windowManager.ts` | 인격 예약 | 7 |
| `src/gui/main/attachments.ts` (새) | 이미지 준비·저장·썸네일 | 8 |
| `src/gui/shared/ipc.ts`, `src/gui/main/ipcArgs.ts`, `src/gui/preload/index.ts` | IPC 추가 | 9 |
| `src/gui/main/conversationHost.ts` | 시작 옵션, 숨은 턴, 이미지 send | 10 |
| `src/gui/main/carryFlow.ts` (새) | 이어가기 흐름 | 11 |
| `src/gui/main/index.ts` | 연결(코덱·흐름·IPC) | 12 |
| `src/gui/renderer/chat/state.ts`, `messages.ts` | 카드·구분선·그림 줄·첫 마디 오류 | 13 |
| `src/gui/renderer/sheets/*`, `chat/ChatWindow.tsx`, `chat/*` | 토글·실패 시트·진행 줄·이어가기 메뉴 | 14 |
| `src/gui/renderer/input/InputBox.tsx`, `chat/Message.tsx` | 첨부 칩·썸네일 | 15 |
| 문서 | CLAUDE.md·roadmap·PRD·probe-results·CostTab 주석 | 16 |

---

### Task 1: 입력·기록·이벤트 타입과 `carryOver.ts`

**Files:**
- Modify: `src/harness/runner.ts`, `src/harness/record/types.ts`, `src/harness/events.ts`, `test/gui-boundary.test.ts`(허용 목록에 `src/harness/carryOver.ts`)
- Create: `src/harness/carryOver.ts`
- Test: `test/harness-carryOver.test.ts`, `test/harness-record-types.test.ts`

**Interfaces:**
- Produces:
  - `runner.ts`: `type InjectedTag = "carrySummary" | "handoff" | "greeting"`, `type InputImage = { path: string; mediaType: "image/png" | "image/jpeg" }`, `UserInput = { text; source; images?: InputImage[]; tag?: InjectedTag }`
  - `carryOver.ts`: `type CarryOver = { kind: "summary" | "handoff"; fromSessionId: string; fromPersona?: string; fromDisplayName?: string; text: string }`, `carryOverSection(c: CarryOver): string`, `subjectParticle(name: string): "이" | "가"`, `parseCarryOver(value: unknown): CarryOver | undefined`
  - `record/types.ts`: `RecordHeader.carryOver?: CarryOver`; user 항목 `images?: string[]`, `tag?: InjectedTag`; 새 항목 `{ type: "handoff_out"; toPersona: string; toDisplayName?: string; toSessionId?: string } & EntryBase`
  - `events.ts`: `input` 이벤트에 `images?: string[]`; `{ type: "carry_over"; carryOver: CarryOver }`

- [x] **Step 1: 실패하는 테스트 작성**

`test/harness-carryOver.test.ts`:
```ts
it("요약 문단", () => {
  expect(carryOverSection({ kind: "summary", fromSessionId: "s1", text: "요약 글" }))
    .toBe("## 이어받은 대화\n\n이전 세션에서 이어지는 대화입니다. 아래는 이전 대화의 요약입니다.\n\n요약 글");
});
it("인수인계 문단은 표시 이름과 조사", () => {
  expect(carryOverSection({ kind: "handoff", fromSessionId: "s1", fromPersona: "yuri", fromDisplayName: "유리", text: "글" }))
    .toBe("## 이어받은 대화\n\n유리가 남긴 인수인계 글입니다. 이 글을 바탕으로 일을 이어받습니다.\n\n글");
});
it("표시 이름이 없으면 인격 이름, 그것도 없으면 이전 담당", () => { /* "yuri가 …", "이전 담당이 …" */ });
it("subjectParticle", () => {
  expect(subjectParticle("민준")).toBe("이");
  expect(subjectParticle("유리")).toBe("가");
  expect(subjectParticle("Rapi")).toBe("가");
  expect(subjectParticle("R2")).toBe("가");
});
it("parseCarryOver는 kind·fromSessionId·text가 글이 아니면 undefined", () => { /* 각 필드 하나씩 깨뜨림 */ });
```

`test/harness-record-types.test.ts`에 더함:
- 머리의 `carryOver`가 맞으면 그대로, 깨졌으면 `carryOver`만 빠지고 머리는 살아남는다.
- user 항목 `images: ["a.png", 3]` → `images`가 글 배열이 아니면 그 필드만 버린다. `tag: "handoff"`는 남고 `tag: "zzz"`는 버린다.
- `handoff_out`은 `toPersona`가 글이어야 하고, 아니면 undefined.

- [x] **Step 2: 실행해 실패 확인**

Run: `npx vitest run test/harness-carryOver.test.ts test/harness-record-types.test.ts`
Expected: FAIL (`carryOver.js`를 찾지 못함, 새 필드 단언 실패)

- [x] **Step 3: 구현**

`subjectParticle`은 마지막 글자가 한글 음절(U+AC00~U+D7A3)이고 `(code - 0xAC00) % 28 !== 0`이면 "이", 그 밖은 "가". `carryOverSection`의 handoff 이름 = `fromDisplayName ?? fromPersona ?? "이전 담당"` + 조사. `parseRecordLine`의 머리 검증이 `parseCarryOver`를 쓴다. `test/gui-boundary.test.ts`의 순수 모듈 목록에 `src/harness/carryOver.ts`를 더하고, CLAUDE.md 규칙 절의 목록은 Task 16에서 고친다.

- [x] **Step 4: 통과 확인**

Run: `npx vitest run test/harness-carryOver.test.ts test/harness-record-types.test.ts test/gui-boundary.test.ts && npm run typecheck`
Expected: PASS. typecheck 오류가 나는 곳(`HarnessEvent` switch의 exhaustive 검사 등)은 새 이벤트를 무시하는 case로 채운다(`carry_over`는 Ink `transcript.ts`·`plain.ts`·GUI 리듀서에서 Task 2·13 전까지 무시).

- [x] **Step 5: Commit**

`git commit -m "feat: 입력에 그림·종류를, 기록에 이어받은 글·넘김 항목을 더한다"`

---

### Task 2: 거르기 `visibleEntries`와 터미널 줄

**Files:**
- Modify: `src/historyFilter.ts`, `src/persona/memory/segment.ts`, `src/sessionHistory.ts`, `src/gui/renderer/chat/state.ts`(history 처리만 `visibleEntries`로)
- Test: `test/historyFilter.test.ts`, `test/persona-memory-segment.test.ts`, `test/sessionHistory.test.ts`

**Interfaces:**
- Consumes: Task 1의 `tag`·`handoff_out`·`images`
- Produces: `visibleEntries(entries: RecordEntry[]): RecordEntry[]` (`isVisibleEntry`를 거친 뒤 `carrySummary` 숨은 구간 제거)

- [x] **Step 1: 실패하는 테스트 작성**

- `historyFilter`: `[user(human), assistant, user(injected, tag carrySummary), assistant("요약"), tool_call, tool_result, user(human), assistant]` → 요약 assistant·도구가 빠지고 마지막 human과 그 응답은 남는다. `tag: "handoff"` 다음 assistant는 남는다. `handoff_out`은 남는다.
- `segment`: 같은 입력에서 기억 구간 글에 "요약"이 들어가지 않는다.
- `sessionHistory.historyLines`: `images: ["a.png","b.png"]`인 user 줄은 `"<글> (그림 2장)"`, `handoff_out { toDisplayName: "유리" }`은 `"— 유리에게 넘겼어요 —"`(표시 이름 없으면 `toPersona`).

- [x] **Step 2: 실패 확인** — `npx vitest run test/historyFilter.test.ts test/persona-memory-segment.test.ts test/sessionHistory.test.ts` → FAIL

- [x] **Step 3: 구현**

`visibleEntries`는 순서대로 훑으며 `carrySummary` user를 만나면 다음 user 항목 전까지 숨김 표시를 켠다. `segment.ts`·`sessionHistory.ts`·GUI `chat/state.ts`의 history 변환이 `isVisibleEntry` 필터 대신 이것을 쓴다. 다시 연 세션의 `carry_over` 터미널 줄("이어받은 대화: <앞 80자>")은 이벤트로 오므로 Ink `transcript.ts`와 `plain.ts`에서 `carry_over`를 notice 한 줄로 그린다(테스트: `test/ink-transcript.test.ts`, `test/ui-plain.test.ts`에 한 줄씩).

- [x] **Step 4: 통과 확인** — 위 테스트와 ink·plain 테스트, `npm run typecheck` PASS

- [x] **Step 5: Commit** — `"feat: 숨은 요약 턴을 화면·기억·터미널에서 뺀다"`

---

### Task 3: 세션 그림 입력, 교체 중 입력(D12), `recordHandoffOut`

**Files:**
- Modify: `src/harness/session.ts`
- Test: `test/harness-session.test.ts`

**Interfaces:**
- Consumes: Task 1 타입
- Produces:
  - `HarnessSession.send(text: string, images?: InputImage[]): void` — 글이 비어도 그림이 있으면 보낸다. 보관 목록은 `UserInput`(source human)을 담는다.
  - user 기록 항목에 `images: images.map(i => i.path)`(그림이 있을 때만), `input` 이벤트에도 같은 `images`.
  - `HarnessSession.recordHandoffOut(entry: { toPersona: string; toDisplayName?: string; toSessionId?: string }): Promise<void>` — 기록 파일이 없으면 아무것도 하지 않음. 쓰기가 끝나길 기다린다.

- [x] **Step 1: 실패하는 테스트 작성**

- `send("", [{ path: "/a.png", mediaType: "image/png" }])` → 가짜 실행기가 `{ text: "", source: "human", images: [...] }`를 받고, 기록 user에 `images: ["/a.png"]`.
- 턴 중 `send("둘째", [img])` → 턴이 끝난 뒤 그림을 실은 채 전달.
- D12: `replace("s2")`가 기록을 읽는 사이(가짜 `records.open`을 지연)에 `send("중간")` → 옛 실행기 세션은 받지 않고 새 연결이 받는다. 읽기가 undefined를 돌려 지금 세션을 둘 때는 지금 연결이 받는다.
- `recordHandoffOut({ toPersona: "yuri", toDisplayName: "유리", toSessionId: "n1" })` → 기록 끝에 `handoff_out`. 기록 파일이 없는 세션에서는 쓰지 않는다.

- [x] **Step 2: 실패 확인** — `npx vitest run test/harness-session.test.ts` → FAIL

- [x] **Step 3: 구현**

D12: `replace`에서 `openResumable` 전에 `this.replacing = true`(연결이 있어도 `send`가 보관), 읽기 실패로 돌아갈 때 끄고 `deliverNextPending()`. 새 연결이 열린 뒤에는 기존 경로로 보관 입력이 나간다.

- [x] **Step 4: 통과 확인** — `npx vitest run test/harness-session.test.ts && npm run typecheck` PASS

- [x] **Step 5: Commit** — `"feat: 세션이 그림 입력을 보내고, 교체 중 입력은 새 연결로 보낸다"`

---

### Task 4: `runInjectedTurn`

**Files:**
- Modify: `src/harness/session.ts`
- Test: `test/harness-session.test.ts`

**Interfaces:**
- Produces:
  - `HarnessSession.runInjectedTurn(text: string, options: { tag: InjectedTag; blockTools: boolean }): Promise<string>`
  - `export const INJECTED_TOOLS_BLOCKED_MESSAGE = "이 요청에서는 도구를 쓰지 않습니다. 글로만 답해 주세요"`
  - `export const INJECTED_TURN_FAILED_MESSAGE = "요청한 턴을 마치지 못했습니다"`, `INJECTED_TURN_EMPTY_MESSAGE = "응답 글이 비어 있습니다"`, `NOT_CONNECTED_MESSAGE = "아직 연결되지 않았습니다"`

- [x] **Step 1: 실패하는 테스트 작성**

- 가짜 실행기가 `text_delta "가"`, `text_delta "나"`, `turn_end` → `"가나"`로 resolve. 실행기가 받은 입력은 `{ text, source: "injected", tag: "carrySummary" }`, 기록 user에 `source: "injected"`, `tag`.
- 서브에이전트 글(`agentId` 있음)은 결과에 넣지 않는다.
- isError `turn_end` → reject(`INJECTED_TURN_FAILED_MESSAGE`를 담은 Error). `disconnected` 끊김 → reject. `close()` → reject. 글이 비면 reject(`INJECTED_TURN_EMPTY_MESSAGE`).
- 턴 중이면 던진다(`BUSY_MESSAGE`), 연결 전이면 `NOT_CONNECTED_MESSAGE`.
- `blockTools: true` 동안 PreToolUse 훅 결과가 `block: INJECTED_TOOLS_BLOCKED_MESSAGE`이고, 사용자 훅 처리기는 불리지 않거나 불려도 결과가 deny로 합쳐진다(분배기 첫 처리기). 턴이 끝난 다음 턴에서는 막지 않는다. `blockTools: false`면 막지 않는다.

- [x] **Step 2: 실패 확인** → FAIL

- [x] **Step 3: 구현**

생성자에서 분배기 맨 앞에 PreToolUse 처리기를 한 번 등록하고, `this.injectedTurn?.blockTools`일 때만 block. `runInjectedTurn`은 `deliver`와 같은 경로로 injected 입력을 보내고(제목은 쓰지 않음), 턴 끝(`finishTurn`)·`session_closed`·`close()`에서 대기 중인 약속을 끝낸다. 결과 글은 본 대화 `text_delta`를 모은 값.

- [x] **Step 4: 통과 확인** → PASS, typecheck PASS

- [x] **Step 5: Commit** — `"feat: 세션이 앱이 넣는 턴 하나를 돌려 응답 글을 돌려준다"`

---

### Task 5: `CarryOver`로 시작·교체

**Files:**
- Modify: `src/harness/session.ts`
- Test: `test/harness-session.test.ts`

**Interfaces:**
- Consumes: Task 1 `CarryOver`·`carryOverSection`
- Produces:
  - `start(resume?: string, options?: { carryOver?: CarryOver }): Promise<void>`
  - `replace(resume?: string, options?: { carryOver?: CarryOver }): Promise<boolean>`
  - 둘 다 `resume`과 `carryOver`를 함께 주면 `Error(CARRY_WITH_RESUME_MESSAGE)`(`"이어받은 글과 이전 세션을 함께 열 수 없습니다"`)를 던진다.

- [x] **Step 1: 실패하는 테스트 작성**

- `start(undefined, { carryOver })` → 실행기 구성 `systemAppend`가 `carryOverSection(carryOver)`로 끝난다(룰북·스킬·인격 뒤). 첫 입력 뒤 기록 머리에 `carryOver`. 이벤트 `carry_over`가 `session_start` 뒤에 한 번.
- `replace(undefined, { carryOver })` → 같은 결과, 새 세션 id.
- 머리에 `carryOver`가 있는 기록을 `replace("s1")`로 열면 `history` 다음에 `carry_over`, `systemAppend` 끝에 같은 문단. 실행기 재연결(`reconnectConfig`)에도 문단이 남는다.
- `carryOver` 없이 `replace()` → 문단도 이벤트도 없다(앞 세션의 것이 남지 않음).
- 함께 주면 던진다.

- [x] **Step 2: 실패 확인** → FAIL

- [x] **Step 3: 구현** — 지금 세션의 `carryOver`를 필드로 들고 `buildConfig`가 끝에 붙인다. 새 머리(`newHeader`)에 넣고, 다시 열면 `record.header.carryOver`에서 읽는다.

- [x] **Step 4: 통과 확인** → PASS, typecheck PASS

- [x] **Step 5: Commit** — `"feat: 이어받은 글로 세션을 시작하고 기록 머리에 남긴다"`

---

### Task 6: SDK 실행기 그림 블록

**Files:**
- Modify: `src/runner/claudeSdk/runner.ts`
- Test: `test/runner-claudeSdk-runner.test.ts`

**Interfaces:**
- Consumes: Task 1 `UserInput.images`
- Produces: `toUserMessage(input: UserInput, readFile: (path: string) => Promise<Buffer>)` 내부 함수(export해 시험). 실행기 옵션에 `readFile?`(기본 `fs.promises.readFile`). 읽기 실패 문구 `IMAGE_READ_FAILED_PREFIX = "그림을 읽지 못해 보내지 않았어요: "`.

- [x] **Step 1: 실패하는 테스트 작성**

- 그림 두 장 + 글 → `message.content`가 `[image(png), image(jpeg), { type: "text", text }]`, 각 `source`는 `{ type: "base64", media_type, data: <base64> }`.
- 글이 빈 문자열이면 text 블록이 없다(Review Focus 1). 공백뿐인 글도 마찬가지.
- 그림이 없으면 지금처럼 `content`가 글.
- 주입한 `readFile`이 던지면 그 입력은 queryFn으로 가지 않고 `error`(`IMAGE_READ_FAILED_PREFIX + basename`)와 isError `turn_end`가 나온다. 다음 입력은 정상 전달.
- `promptSource`: 그림 입력의 UserPromptSubmit 비교는 글 기준(빈 글이면 human).

- [x] **Step 2: 실패 확인** — `npx vitest run test/runner-claudeSdk-runner.test.ts` → FAIL

- [x] **Step 3: 구현** — `send`는 대기 사슬 안에서 메시지를 만든 뒤 대기열에 넣는다(읽기가 비동기이므로 순서 유지).

- [x] **Step 4: 통과 확인** → PASS, typecheck PASS

- [x] **Step 5: Commit** — `"feat: SDK 실행기가 입력의 그림을 그림 블록으로 보낸다"`

---

### Task 7: 요청 글과 인격 예약

**Files:**
- Create: `src/app/carryPrompts.ts`
- Modify: `src/gui/main/windowManager.ts`
- Test: `test/app-carryPrompts.test.ts`, `test/gui-windowManager.test.ts`

**Interfaces:**
- Produces:
  - `SUMMARY_REQUEST: string`, `handoffRequest(toDisplayName: string): string`, `GREETING_REQUEST: string`
  - `WindowManager.reservePersona(id: number, persona: string): ClaimResult`, `releaseReservation(id: number): void`. `claimPersona`·`holderOfPersona`·`focusIfOpen({persona})`가 다른 창의 예약도 본다. 같은 창의 `claimPersona(id, 예약한 인격)`은 예약을 잡음으로 바꾼다. `remove(id)`는 예약도 지운다.

- [x] **Step 1: 실패하는 테스트 작성**

- `carryPrompts`: `SUMMARY_REQUEST`가 "목표", "결정", "남은 일", "파일", "도구" 를 담는다. `handoffRequest("유리")`가 `"유리에게 이 일을 넘깁니다"`로 시작. `GREETING_REQUEST`가 "인사"와 "이어갈 일"을 담는다.
- 창 관리자: 창 1이 "yuri" 예약 → 창 2의 `claimPersona(2, "yuri")`는 `{ ok: false, holder: 창1 }`. 창 1 `claimPersona(1, "yuri")`는 ok이고 예약이 없어진다. `releaseReservation(1)` 뒤 창 2가 잡을 수 있다. 창 1 `remove` 뒤에도 잡을 수 있다(Review Focus 5). 이미 창 2가 잡은 인격을 창 1이 예약하면 `{ ok: false, holder: 창2 }`. 한 창에 예약은 하나(새 예약은 앞 예약을 바꿈).

- [x] **Step 2: 실패 확인** → FAIL

- [x] **Step 3: 구현** — 요청 글 본문은 spec 6.1절 요약대로(한국어, 인사·맺음말 없이 요약만, 도구 쓰지 말 것 / 받는 쪽에게 말하듯, 사실을 빠뜨리지 말 것 / 받았다는 인사와 이어갈 일을 짧게).

- [x] **Step 4: 통과 확인** → PASS

- [x] **Step 5: Commit** — `"feat: 이어가기 요청 글과 인격 예약을 더한다"`

---

### Task 8: 첨부 저장소 `attachments.ts`

**Files:**
- Create: `src/gui/main/attachments.ts`
- Test: `test/gui-attachments.test.ts`

**Interfaces:**
- Produces:
```ts
export interface ImageCodec {
  decode(bytes: Uint8Array): DecodedImage | undefined;   // 읽지 못하면 undefined
}
export interface DecodedImage {
  width: number; height: number;
  resize(width: number, height: number): DecodedImage;
  toPng(): Uint8Array;
  toJpeg(quality: number): Uint8Array;
}
export type AttachmentResult =
  | { ok: true; kind: "image"; id: string; name: string; thumb: string }
  | { ok: true; kind: "path"; path: string; name: string }
  | { ok: false; name: string; reason: string };
export interface AttachmentStore {
  prepare(input: { name?: string; bytes: Uint8Array }): Promise<AttachmentResult>;
  resolve(id: string): InputImage | undefined;
  thumbnail(path: string): Promise<string | undefined>;
}
export function createAttachmentStore(deps: { dir: string; codec: ImageCodec; now(): Date }): AttachmentStore;
export const ATTACHMENT_LIMITS = { maxSourceBytes: 20 * 1024 * 1024, maxPerMessage: 5, maxEdge: 1568, maxStoredBytes: 3_932_160, jpegQuality: 80, thumbEdge: 160 } as const;
```
  문구: `"지원하지 않는 그림 형식이에요"`, `"그림이 너무 커요"`, `"읽을 수 없는 그림이에요"`, `"그림을 저장하지 못했어요"`, 이름 없는 입력은 `"붙여넣은 그림"`.

- [x] **Step 1: 실패하는 테스트 작성** (임시 폴더 + 가짜 코덱)

- 형식은 파일 머리로 판정: png(`89 50 4E 47`), jpeg(`FF D8 FF`), gif(`GIF8`), webp(`RIFF....WEBP`). 그 밖은 "지원하지 않는 그림 형식이에요".
- 20MB 초과 원본은 디코드 전에 거절.
- 2000×1000 png → 1568×784로 줄여 png 저장. 1000×800은 줄이지 않음. jpeg 원본은 jpeg(`.jpg`)로, gif·webp는 png로.
- png 인코드가 3.75MB 초과 → `toJpeg(80)`, 그래도 초과면 "그림이 너무 커요".
- 저장 경로가 `<dir>/2026-12/<sha256 16자>.png`. 같은 바이트를 두 번 넣으면 파일 하나, 결과 id는 둘 다 resolve된다(Review Focus 3). 이름 없으면 "붙여넣은 그림".
- `resolve`는 이 저장소가 만든 id만(모르는 id는 undefined). `resolve(id)`의 `mediaType`이 저장 형식과 맞다.
- `thumbnail`: `<dir>` 안 실제 경로면 data URL(`data:image/png;base64,`), 밖(`/etc/x.png`, `<dir>/../x.png`, `<dir>` 안을 가리키지 않는 심볼릭 링크)이면 undefined, 없는 파일이면 undefined.
- 쓰기 실패(폴더 자리에 파일을 둠) → "그림을 저장하지 못했어요".

- [x] **Step 2: 실패 확인** — `npx vitest run test/gui-attachments.test.ts` → FAIL

- [x] **Step 3: 구현** — 임시 파일 → rename. id는 `randomUUID()`이고 메모리 맵(id → InputImage)에 둔다.

- [x] **Step 4: 통과 확인** → PASS, typecheck PASS

- [x] **Step 5: Commit** — `"feat: 첨부 그림을 확인·축소해 앱 폴더에 저장한다"`

---

### Task 9: IPC 계약

**Files:**
- Modify: `src/gui/shared/ipc.ts`, `src/gui/main/ipcArgs.ts`, `src/gui/preload/index.ts`
- Test: `test/gui-ipc.test.ts`, `test/gui-ipcArgs.test.ts`

**Interfaces:**
- Consumes: Task 8 `AttachmentResult`(타입을 `ipc.ts`로 옮기거나 `ipc.ts`에서 정의하고 `attachments.ts`가 가져온다 — `ipc.ts`에 정의한다)
- Produces (`AppApi`):
  - `newConversation(persona: string, inNewWindow: boolean, carry: boolean): Promise<void>`
  - `continueWithPersona(sessionId: string, persona: string): Promise<void>`
  - `resolveCarryFailure(choice: CarryChoice): Promise<void>`, `type CarryChoice = "retry" | "fresh" | "cancel"`
  - `retryGreeting(): Promise<void>`
  - `prepareAttachment(input: { name?: string; bytes: Uint8Array }): Promise<AttachmentResult>`
  - `pickAttachments(): Promise<AttachmentResult[]>`
  - `attachmentThumb(path: string): Promise<string | undefined>`
  - `send(text: string, files: string[], imageIds: string[]): Promise<void>`
- Produces (`MainToRenderer`):
  - `{ channel: "carry:state"; state: CarryState }`, `type CarryState = { phase: "idle" } | { phase: "summarizing" } | { phase: "handoff"; toDisplayName: string } | { phase: "failed"; kind: "summary" | "handoff" }`
  - `{ channel: "carry:handoffDone"; toDisplayName: string }`
  - `{ channel: "greeting:failed" }`
- `ipcArgs.ts`: `parseNewConversationArgs`에 `carry` 불리언, `parseContinueWithPersonaArgs`, `parseCarryChoice`, `parsePrepareAttachmentArgs`(`bytes`는 `Uint8Array`이고 길이 20MB 이하, 아니면 undefined), `parseSendArgs`의 `imageIds`(글 배열, 최대 5개, 넘으면 undefined), `parsePathArg` 재사용.

- [x] **Step 1: 실패하는 테스트 작성** — `isMainToRenderer`가 새 메시지 세 개를 받고, `phase`가 모르는 값이면 거절. 인자 좁히기마다 맞는 값·틀린 값(`carry: "yes"`, `imageIds` 6개, `bytes` 일반 배열). `INVOKE_CHANNELS`에 새 메서드 이름.

- [x] **Step 2: 실패 확인** → FAIL

- [x] **Step 3: 구현** — preload는 새 invoke 메서드를 노출한다. 실제 main 처리기는 Task 12에서 잇는다. 그때까지 typecheck가 통과하도록 `index.ts` 처리기 표에는 기존 동작으로 두는 임시 처리기를 넣는다(`carry`·`imageIds`는 무시, 새 메서드는 아무것도 하지 않거나 `{ ok: false, reason: "아직 준비되지 않았어요" }`).

- [x] **Step 4: 통과 확인** → PASS, typecheck PASS

- [x] **Step 5: Commit** — `"feat: 이어가기·첨부 IPC 계약을 더한다"`

---

### Task 10: 대화 호스트 — 시작 옵션, 숨은 턴, 그림 보내기

**Files:**
- Modify: `src/gui/main/conversationHost.ts`
- Test: `test/gui-conversationHost.test.ts`

**Interfaces:**
- Consumes: Task 3·4·5 세션 메서드, Task 8 `AttachmentStore`, Task 9 메시지
- Produces (`ConversationHost`):
  - `start(resume?: string, options?: { carryOver?: CarryOver }): Promise<void>`
  - `replaceSession(resume?: string, options?: { carryOver?: CarryOver }): Promise<boolean>` — `carryOver`가 있으면 `conversation:reset`을 세션 교체 **전**에 보내고, 교체 뒤 빈 새 대화 reset은 보내지 않는다(카드가 지워지지 않게).
  - `send(text: string, files: string[], imageIds: string[]): void` — `deps.attachments.resolve`로 그림을 얻고 모르는 id는 버리고 경고 한 번(`UNKNOWN_ATTACHMENT_MESSAGE = "알 수 없는 첨부를 뺐어요"`).
  - `runInjectedTurn(text: string, options: { tag: InjectedTag; blockTools: boolean; hidden: boolean }): Promise<string>` — `hidden`이면 그 턴 동안 `session:event`를 보내지 않는다(비용·인격 표시 처리는 그대로).
  - `recordHandoffOut(entry): Promise<void>` — 세션의 같은 메서드.
  - `readonly displayName: string | undefined` — 인격 표시 이름(인격 런타임 스냅샷에서, 없으면 undefined).
  - deps에 `attachments: Pick<AttachmentStore, "resolve">`.

- [x] **Step 1: 실패하는 테스트 작성**

- `hidden: true` 숨은 턴: 그 턴의 `text_delta`·`tool_start`·`turn_result` 등이 `post`로 나가지 않는다. `turn_end` 뒤 늦게 오는 같은 턴 이벤트(`turn_result`)도 나가지 않고, 다음 사람 턴의 이벤트는 나간다(Review Focus 4). 숨은 턴 중 `interrupt()` → 약속이 reject.
- `hidden: false`면 그대로 보낸다.
- `send("본문", ["/p/x.txt"], ["id1", "zzz"])` → 세션 `send("본문\n\n/p/x.txt", [img1])`, 경고 한 번.
- `replaceSession(undefined, { carryOver })` → 메시지 순서 `conversation:reset` → `session:event carry_over`, 교체 뒤 reset 없음.
- `start(undefined, { carryOver })`가 세션 `start`에 옵션을 넘긴다.

- [x] **Step 2: 실패 확인** → FAIL

- [x] **Step 3: 구현** — 숨김 판정은 "숨은 턴을 시작한 뒤부터, 그 턴의 `turn_result`를 받을 때까지"로 둔다(`turn_result`는 세션이 `turn_end` 처리에서 내므로 숨김 해제는 그 뒤).

- [x] **Step 4: 통과 확인** → PASS, typecheck PASS

- [x] **Step 5: Commit** — `"feat: 대화 호스트가 이어받은 글로 열고 숨은 턴을 돌린다"`

---

### Task 11: 이어가기 흐름 `carryFlow.ts`

**Files:**
- Create: `src/gui/main/carryFlow.ts`
- Test: `test/gui-carryFlow.test.ts`

**Interfaces:**
- Consumes: Task 7 요청 글·예약, Task 10 호스트 메서드
- Produces:
```ts
export type CarryHost = Pick<ConversationHost,
  "sessionId" | "persona" | "displayName" | "hasRecord" | "replaceSession" | "runInjectedTurn" | "recordHandoffOut" | "interrupt">;
export interface CarryFlowDeps {
  host(): CarryHost | undefined;
  displayNameOf(persona: string): Promise<string>;
  reserve(persona: string): { ok: true } | { ok: false; focusHolder(): void };
  release(): void;
  /** 인격을 바꿔 새 호스트를 열고 시작이 끝나길 기다린다. 열지 못하면 undefined */
  /** carryOver가 undefined면 이어받지 않은 빈 새 세션(첫 마디 없음) */
  switchPersona(persona: string, carryOver: CarryOver | undefined): Promise<CarryHost | undefined>;
  post(message: MainToRenderer): void;
  warn(text: string): void;
}
export interface CarryFlow {
  summarize(): Promise<void>;
  handOff(persona: string): Promise<void>;
  resolveFailure(choice: CarryChoice): Promise<void>;
  retryGreeting(): Promise<void>;
  /** 창을 닫음·앱 종료: 진행 중 턴을 멈추고 예약을 푼다 */
  cancel(): Promise<void>;
  readonly active: boolean;
}
export function createCarryFlow(deps: CarryFlowDeps): CarryFlow;
```

- [x] **Step 1: 실패하는 테스트 작성** (가짜 호스트·의존성)

- `summarize`: `carry:state summarizing` → `runInjectedTurn(SUMMARY_REQUEST, { tag: "carrySummary", blockTools: true, hidden: true })` → `replaceSession(undefined, { carryOver: { kind: "summary", fromSessionId: "s1", text: "요약" } })` → `carry:state idle`. 기록이 없는 호스트면 아무것도 하지 않음.
- 요약 실패 → `carry:state failed summary`. `resolveFailure("retry")` → 다시 요약. `"fresh"` → `replaceSession()`(carryOver 없음) 뒤 idle. `"cancel"` → 교체 없이 idle.
- `handOff("yuri")`: `reserve("yuri")` → `carry:state handoff toDisplayName "유리"` → `runInjectedTurn(handoffRequest("유리"), { tag: "handoff", blockTools: true, hidden: false })` → `recordHandoffOut({ toPersona: "yuri", toDisplayName: "유리" })` → `carry:handoffDone` → `switchPersona("yuri", { kind: "handoff", fromSessionId, fromPersona, fromDisplayName, text })` → 새 호스트 `runInjectedTurn(GREETING_REQUEST, { tag: "greeting", blockTools: false, hidden: false })` → idle. 순서를 호출 기록으로 단언.
- 예약 실패 → `focusHolder()` 호출, 턴을 돌리지 않음.
- 인수인계 실패 → `failed handoff`. `"cancel"` → `release()`, 교체 없음. `"fresh"` → `switchPersona("yuri", undefined)`, 첫 마디 없음.
- 첫 마디 실패 → `greeting:failed`. `retryGreeting()` → 같은 요청 다시.
- `switchPersona`가 undefined(열기 실패) → 첫 마디 없이 idle.
- `cancel()` 중 진행 중 턴 → `interrupt()`, `release()`, 그 뒤 실패 시트를 띄우지 않는다. `active`는 흐름 중 참.
- 흐름 중 두 번째 `summarize`/`handOff`는 무시.

- [x] **Step 2: 실패 확인** → FAIL

- [x] **Step 3: 구현** — `fromDisplayName`은 지금 호스트의 `displayName`, 없으면 `displayNameOf(host.persona)`.

- [x] **Step 4: 통과 확인** → PASS, typecheck PASS

- [x] **Step 5: Commit** — `"feat: 요약 이어받기와 인수인계 흐름을 조립한다"`

---

### Task 12: main 연결

**Files:**
- Modify: `src/gui/main/index.ts`
- Test: 기존 테스트 전체(`npm test`)와 typecheck. Electron을 아는 파일이라 단위 테스트를 더하지 않는다.

**Interfaces:**
- Consumes: Task 7·8·9·10·11
- Produces:
  - `nativeImageCodec(): ImageCodec` — `nativeImage.createFromBuffer`(비었으면 undefined), `resize({ width, height, quality: "best" })`, `toPNG()`, `toJPEG(q)`.
  - 창마다 `createCarryFlow` 하나(`ChatEntry.carry`), 창이 닫힐 때와 종료 때 `carry.cancel()`.
  - `switchPersona(entry, persona, resume?, carryOver?)`가 `Promise<ConversationHost | undefined>`를 돌려주고, `startHost`는 `runHostStart`의 약속을 돌려준다. 열기 실패(`openFailed`)면 undefined.
  - `newConversation(windowId, persona, inNewWindow, carry)`: `carry`이고 새 창이 아니면 같은 인격 → `carry.summarize()`, 다른 인격 → `carry.handOff(persona)`. 아니면 지금 동작.
  - `continueWithPersona(windowId, sessionId, persona)`: `openSession` 뒤 `carry.handOff(persona)`.
  - `resolveCarryFailure`, `retryGreeting`, `prepareAttachment`, `pickAttachments`(`dialog.showOpenDialog` 여러 파일, 이미지 확장자면 읽어 `prepare`, 아니면 `{ kind: "path" }`), `attachmentThumb` 처리기. 첨부 저장소는 프로세스당 하나(`<configDir>/attachments`).
  - 예약: `reserve`는 `windowManager.reservePersona`, holder가 있으면 `focusHolder`가 그 창 `focus()`.

- [x] **Step 1: 구현** — Task 9의 임시 처리기를 실제 처리기로 바꾼다.
- [x] **Step 2: 확인** — `npm test && npm run typecheck && npm run gui:build` 모두 성공
- [x] **Step 3: Commit** — `"feat: main이 이어가기 흐름과 첨부 처리를 잇는다"`

---

### Task 13: 대화 리듀서와 문구

**Files:**
- Modify: `src/gui/renderer/chat/state.ts`, `src/gui/renderer/messages.ts`
- Test: `test/gui-chat-state.test.ts`

**Interfaces:**
- Consumes: Task 1 `carry_over`·`input.images`·`handoff_out`, `subjectParticle`, Task 9 메시지
- Produces:
  - `ChatItem`에 `{ kind: "carryCard"; id; carry: "summary" | "handoff"; fromDisplayName?: string; text: string }`, `{ kind: "handoffDivider"; id; toDisplayName: string }`, user 항목 `images?: string[]`, warning 항목 `retryGreeting?: true`
  - `ChatAction`에 `{ type: "handoffDone"; toDisplayName: string }`, `{ type: "greetingFailed" }`
  - 문구 키: `carrySummaryTitle: "이전 대화 요약"`, `carryHandoffTitle: "{name}{particle} 남긴 글"`, `handoffDivider: "{name}에게 넘겼어요"`, `greetingFailed: "첫 인사를 받지 못했어요"`, `retry`(있으면 재사용), `imageMissing: "그림을 찾을 수 없어요"`, `carrying: "이어가는 중이에요"`, `summarizing: "요약 중"`, `carryToggle: "지금 대화 이어받기"`, `continueWithPersona: "다른 인격과 이어가기"`, `carryFailedSummary: "요약하지 못했어요"`, `carryFailedHandoff: "인수인계를 쓰지 못했어요"`, `carryRetry: "다시 시도"`, `carryFreshSummary: "요약 없이 새 세션"`, `carryFreshHandoff: "이어받지 않고 새 세션"`, `carryCancel: "취소"`, `pastedImage: "붙여넣은 그림"`, `imageLimit: "그림은 한 번에 5장까지 보낼 수 있어요"`, `attachButton: "파일 첨부"`. `imageNotYet` 키는 지운다.

- [x] **Step 1: 실패하는 테스트 작성**

- `carry_over`(handoff, fromDisplayName "민준") → 맨 앞에 `carryCard`, 제목 문구 `t("carryHandoffTitle", …)`가 "민준이 남긴 글". "유리" → "유리가 남긴 글".
- `reset` 뒤 `carry_over` → 카드 하나.
- `history`의 `handoff_out` → `handoffDivider`. `handoffDone` 액션 → 끝에 구분선.
- `input` 이벤트(human, images) → user 항목 `images`. `userSent` 뒤 같은 입력이 와도 중복되지 않는 기존 규칙 유지.
- `greetingFailed` → `warning`(`retryGreeting: true`).

- [x] **Step 2: 실패 확인** → FAIL
- [x] **Step 3: 구현**
- [x] **Step 4: 통과 확인** → PASS, typecheck PASS
- [x] **Step 5: Commit** — `"feat: 대화 목록에 이어받은 글 카드·넘김 구분선·그림 줄을 그린다"`

---

### Task 14: 시트·진행 줄·이어가기 메뉴

**Files:**
- Modify: `src/gui/renderer/sheets/PersonaSheet.tsx`, `sheets/SessionSheet.tsx`, `sheets/SessionItem.tsx`, `chat/ChatWindow.tsx`, `chat/ChatView.tsx`(또는 항목 그리는 파일), `chat/Message.tsx`, `styles.css`
- Create: `src/gui/renderer/sheets/CarryFailedSheet.tsx`, `src/gui/renderer/chat/CarryCard.tsx`
- Test: `test/gui-sheets.test.tsx`, `test/gui-chat-items.test.tsx`, `test/gui-chatWindow.test.tsx`

**Interfaces:**
- Consumes: Task 9 API·메시지, Task 13 항목·문구
- Produces:
  - `PersonaSheet` 새 prop `carry?: { enabled: boolean }`: `mode === "newConversation"`일 때만 토글 표시, `enabled` 거짓이면 비활성. `onPick(name, carry: boolean)`. 새 mode `"continueWith"`(토글 없음, 지금 인격 제외 목록).
  - `SessionItem` 새 prop `onContinueWith?(): void` → 항목의 "⋯" 메뉴에 "다른 인격과 이어가기".
  - `CarryFailedSheet({ kind, onChoose })`
  - `CarryCard({ item })`: 접힌 머리(제목), 누르면 본문 `Markdown`.

- [x] **Step 1: 실패하는 테스트 작성**

- 시트: 토글 기본 꺼짐, `enabled: false`면 비활성, 새 창 모드엔 없음, 켜고 고르면 `onPick("yuri", true)`.
- `continueWith` 모드: 지금 인격이 목록에 없고 다른 창 인격은 비활성.
- 실패 시트: kind별 제목·세 버튼 문구, 누르면 `onChoose("retry"|"fresh"|"cancel")`.
- `CarryCard`: 처음엔 본문이 없고 누르면 보인다.
- `ChatWindow`: `carry:state summarizing` → 진행 줄 "요약 중"과 입력 막힘("이어가는 중이에요"), `idle` → 풀림. `failed` → 실패 시트, 고르면 `api.resolveCarryFailure`. `handoff` → 입력 막힘. warning의 다시 시도가 `retryGreeting`이면 `api.retryGreeting()`. 세션 항목 "다른 인격과 이어가기" → continueWith 시트 → `api.continueWithPersona(id, name)`. 새 대화 시트 토글 `enabled`는 지금 세션 기록 여부(`window:state`의 phase가 `chat`이고 sessionId 있음).

- [x] **Step 2: 실패 확인** → FAIL
- [x] **Step 3: 구현** — 스타일은 기존 카드·구분선 클래스와 같은 면·헤어라인, 색은 `--c-*`만.
- [x] **Step 4: 통과 확인** — 위 테스트, `test/gui/renderer/styleColors.test.ts`, typecheck PASS
- [x] **Step 5: Commit** — `"feat: 이어받기 토글·실패 시트·카드·이어가기 메뉴를 그린다"`

---

### Task 15: 입력창 첨부와 말풍선 썸네일

**Files:**
- Modify: `src/gui/renderer/input/InputBox.tsx`, `chat/Message.tsx`, `chat/ChatWindow.tsx`, `styles.css`
- Test: `test/gui-input.test.tsx`, `test/gui-chat-items.test.tsx`

**Interfaces:**
- Consumes: Task 9 `prepareAttachment`·`pickAttachments`·`attachmentThumb`·`send`, Task 13 user `images`
- Produces:
  - `InputBoxProps`에 `prepareAttachment(input): Promise<AttachmentResult>`, `pickAttachments(): Promise<AttachmentResult[]>`, `onSubmit(text: string, files: string[], imageIds: string[])`, `disabledReason?: string`
  - 칩 상태 `{ key; name; state: "preparing" | "ready" | "failed"; kind: "image" | "path"; id?; path?; thumb?; reason? }`
  - `Message`의 user 그림 줄: `images` 경로마다 `attachmentThumb`, 못 받으면 "그림을 찾을 수 없어요" 자리. 썸네일 읽기는 `ChatWindow`가 넘기는 `loadThumb(path)`.

- [x] **Step 1: 실패하는 테스트 작성**

- 붙여넣기: 클립보드 `image/png` 파일 → `prepareAttachment({ name: undefined 또는 파일 이름, bytes })`, 준비 중 칩 → ready 칩(썸네일). 이름 없으면 "붙여넣은 그림". 같은 그림 두 번 → 칩 둘.
- 끌어 놓기: 이미지 확장자 → `prepareAttachment`, 아니면 `pathForFile` 경로 칩.
- 📎: `pickAttachments` 결과를 칩으로.
- 5장째 다음 이미지 → 칩을 만들지 않고 "그림은 한 번에 5장까지 보낼 수 있어요".
- 실패 결과 → 이유를 보인 칩, 보낼 때 빠진다.
- 준비 중 칩이 있으면 Enter로 보내지 않는다.
- 보내기: `onSubmit("글", ["/p/a.txt"], ["id1"])`. 글이 비어도 ready 그림이 있으면 보낸다. ✕로 뺀 칩은 빠진다.
- `disabledReason`이 있으면 입력창이 막히고 그 문구.
- `Message`: 썸네일 `img`, 읽기 실패면 자리 문구.

- [x] **Step 2: 실패 확인** → FAIL
- [x] **Step 3: 구현** — 바이트는 `File.arrayBuffer()`로 읽어 `Uint8Array`로 넘긴다.
- [x] **Step 4: 통과 확인** — 위 테스트, 경계·색 시험, typecheck PASS
- [x] **Step 5: Commit** — `"feat: 입력창에서 그림을 붙여넣고 끌어 놓고 골라 보낸다"`

---

### Task 16: 문서

**Files:**
- Modify: `CLAUDE.md`, `docs/roadmap.md`, `docs/gui/screens/sessions.md`, `docs/gui/screens/input-question.md`, `docs/suberpowers/notes/probe-results.md`, `src/gui/renderer/side/CostTab.tsx`(12행 주석), 필요하면 `README.md`

- [x] **Step 1: 고치기**
  - CLAUDE.md 구조 표: `runner.ts`(`InputImage`·`InjectedTag`·`UserInput`), `carryOver.ts`(새 줄), `record/types.ts`(머리 `carryOver`, user `images`·`tag`, `handoff_out`), `events.ts`(`carry_over`, `input.images`), `session.ts`(`send(text, images?)`, `runInjectedTurn`, `start`·`replace` 옵션, `recordHandoffOut`, 교체 중 입력 보관), SDK `runner.ts`(그림 블록), `historyFilter.ts`(`visibleEntries`), `sessionHistory.ts`, `segment.ts`, `carryPrompts.ts`(새 줄), `gui/shared/ipc.ts`·`gui/main/`(`carryFlow.ts`·`attachments.ts`·예약)·`gui/renderer/`. 규칙 절의 화면 순수 모듈 목록에 `src/harness/carryOver.ts`.
  - roadmap: 3b-1 병합(PR #21), 3b-2 구현, 후속 메모 (a) 해결.
  - PRD: `sessions.md` 1단계 "실행기 턴으로 돌릴지 … spec 3에서" → 실행기 턴(앱이 넣은 injected 입력, tag), 73행 기록 방식 → tag·`handoff_out`. `input-question.md` 21행 → `UserInput.images`, 3b-2에서 넣음.
  - probe-results에 "spec 3b-2 사용자 확인": 같은 인격 이어받기(요약 카드, 첫 마디 없음), 다른 인격 인수인계(스트리밍·구분선·남긴 글 카드·첫 마디), 이전 세션에서 다른 인격과 이어가기, 실패 시트 세 선택지(Esc로), 그림 붙여넣기·끌어 놓기·📎, 5장 제한, 다시 연 세션 썸네일, 인격이 그림 내용을 말하는지.
  - `CostTab.tsx:12` 주석: `turn_result`가 아니라 `cost:summary`·`conversation:reset`을 받을 때 다시 읽는다.
- [x] **Step 2: 확인** — `npm test && npm run typecheck` PASS
- [x] **Step 3: Commit** — `"docs: spec 3b-2 구현을 구조 표·로드맵·PRD·사용자 확인 목록에 반영한다"`
