# 경계와 하네스 코어 Implementation Plan

> **agentic worker에게:** REQUIRED SUB-SKILL: 이 plan을 task 단위로 구현하려면 suberpower:subagent-driven-development(권장) 또는 suberpower:executing-plans를 사용하세요. Step은 추적을 위해 checkbox(`- [ ]`) 문법을 사용합니다.

**Goal:** 하네스와 실행기 사이에 ① 루프 경계를 만들어 Claude Agent SDK를 실행기 하나로 내리고, 세션 기록·이벤트·훅·권한 모드·제품 기능 도구·one-shot 호출을 하네스가 갖게 한다.

**Architecture:** `src/harness/`가 계약(`Runner`, `HarnessEvent`, 훅 지점, `HarnessTool`, `ModelClient`)과 하네스 세션·세션 기록·옮기기를 갖는다. `src/runner/claudeSdk/`가 계약을 SDK로 구현한다. 화면·인격·기억은 하네스 타입만 본다. 터미널판은 단계마다 지금처럼 동작한다.

**Tech Stack:** TypeScript, vitest, `@anthropic-ai/claude-agent-sdk` ^0.3.306, `@anthropic-ai/sdk`(새로), Ink.

**Spec:** `docs/suberpowers/specs/2026-12-15-harness-boundary-design.md` (결정 근거: `docs/architecture/layers.md`, `docs/architecture/boundary-inventory.md`)

## Global Constraints

- `any` 금지. 외부 입력은 `unknown`에서 좁힌다.
- TDD: 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. 테스트는 `test/<이름>.test.ts`.
- 자동 테스트에서 실제 API를 부르지 않는다. SDK는 가짜 `queryFn`, Anthropic 어댑터는 가짜 클라이언트.
- API 키를 출력하거나 파일·로그에 남기지 않는다.
- 사용자에게 보이는 문구는 한국어.
- 완료 후 `@anthropic-ai/claude-agent-sdk`를 import하는 곳은 `src/runner/claudeSdk/` 아래뿐이다.
- 앱 이름에 기대지 않는다. 설정 폴더는 기존 `configDir`(지금 `~/.config/claud3`, `CLAUD3_CONFIG_DIR`)를 받아 쓴다.
- 각 task 끝에 `npm test`와 `npm run typecheck`가 통과해야 한다.
- 문서 갱신: 구조가 바뀌는 task는 CLAUDE.md 구조 표의 해당 줄을 같은 commit에서 고친다.

## Review Focus

1. 옮긴 세션의 기억 커서: 기억 파일의 `cursor`(SDK uuid)가 하네스 기록 항목 id와 맞아 이미 기록한 구간을 다시 기록하지 않아야 한다.
2. 새 구조에서 SDK 실행기가 만든 SDK 기록(`entrypoint: sdk-ts`)을 옮기기가 다시 옮기지 않아야 한다.
3. 서브에이전트 실행 중 메인 대화의 글과 도구 줄이 섞이지 않아야 한다(`agentId`).
4. 계획 모드에서 편집·`Bash`가 실제로 막히고, `submit_plan` 승인 뒤 모드가 바뀌어야 한다.
5. 기록 파일에 깨진 줄·잘린 마지막 줄이 있어도 목록·이전 대화·기억이 나머지를 읽어야 한다.

---

### Task 1: probe (SDK 동작 확인)

버릴 코드다. 저장소에 스크립트를 넣지 않고 scratchpad에서 돌린다. 키는 `security find-generic-password -s anthropic-api -w`로 읽어 env로만 넘긴다. 모델은 `claude-haiku-5-5`.

- [x] **Step 1:** `disallowedTools: ["AskUserQuestion","ExitPlanMode","TodoWrite"]`(이 버전에 작업 도구 `TaskCreate` 등이 있으면 함께)와 in-process MCP 도구 `ask_user`·`update_todos`를 넣고 "할 일을 세 개 적고, 사용자에게 무엇부터 할지 물어봐"를 보낸다. 확인: 하네스 도구가 불리는지, 꺼진 도구를 부르려다 실패하는 메시지가 있는지.
- [x] **Step 2:** `permissionMode: "default"`, `settingSources: []`에서 Read·Glob·Bash·Edit를 차례로 시키고 `canUseTool`이 불린 도구를 기록한다.
- [x] **Step 3:** `Agent` 도구로 서브에이전트 하나가 Read를 하게 하고, `stream_event`·`assistant`·`user` 메시지의 `parent_tool_use_id`를 기록한다.
- [x] **Step 4:** `@anthropic-ai/sdk`를 scratchpad에 설치하고, 기억 기록 프롬프트(`buildRecordPrompt` 결과 하나)를 Messages API 구조화 출력(공식 문서의 `output_config.format` json_schema)으로 보내 `parseRecordOutput`이 받는지 확인한다.
- [x] **Step 5:** 결과를 `docs/suberpowers/notes/probe-results.md`에 "## 경계 probe (2026-12-15)" 절로 적고 commit. Step 1이 실패하면 절 끝에 "SDK 실행기는 내장 도구를 권한 콜백에서 가로채 하네스 처리기로 돌린다"를 적고, Task 8 Step 3을 그 방식으로 한다(계약·이벤트는 그대로).

### Task 2: 하네스 계약 타입과 가격표

**Files:**
- Create: `src/harness/events.ts`, `src/harness/runner.ts`, `src/harness/pricing.ts`
- Modify: `src/permissionModes.ts`(SDK 타입 대신 하네스 `PermissionMode`)
- Test: `test/harness-pricing.test.ts`, `test/permissionModes.test.ts`

**Interfaces:**
- Produces (`events.ts`):
  - `type PermissionMode = "default" | "acceptEdits" | "plan" | "auto"`
  - `interface TokenUsage { input: number; cacheRead: number; cacheWrite: number; output: number }`
  - `type RunnerEvent` = spec 4절 표에서 "내는 곳"이 실행기인 이벤트(`text_delta`, `thinking_delta`, `tool_start`, `tool_end`, `agent_start`, `agent_end`, `token_usage`, `compact_start`, `compact_done`, `compact_failed`, `error`)와 `{ type: "turn_end"; usage: TokenUsage; model: string; isError: boolean; errorMessage?: string }`, `{ type: "runner_state" }`(상태가 바뀌었음을 알림)
  - `type HarnessEvent` = spec 4절 표 전부. `history`는 `entries: RecordEntry[]`(Task 5의 타입. 이 task에서는 `import type`만)
- Produces (`runner.ts`): spec 3절의 `Runner`, `RunnerOpenParams`(spec 필드에 하네스 세션 id `sessionId: string`과 하네스 모드 `permissionMode: () => PermissionMode`를 더함. 훅 입력에 하네스 세션 id를 넣고, SDK 실행기가 `auto`를 넘기기 위해서다), `RunnerConfig`, `RunnerCallbacks`, `RunnerSession`, `RunnerState = { runnerId: string; value: unknown }`, `RunnerLimit = { item: string; note: string }`, `UserInput = { text: string; source: "human" | "injected" }`, `ModelOption = { id: string; label: string; description?: string }`, `ToolPermissionRequest = { toolName: string; toolUseId: string; input: Record<string, unknown>; summary: string; agentId?: string; signal?: AbortSignal }`, `ToolPermissionDecision = { behavior: "allow" } | { behavior: "deny"; message: string }`, `McpServerSpec = unknown`(spec 2에서 정함). `HookPoint`·`HookInput`·`HookOutcome`은 Task 3에서 정의하고 여기서 `import type`.
- Produces (`pricing.ts`): `estimateCostUsd(model: string, usage: TokenUsage, table?: PriceTable): number`, `DEFAULT_PRICE_TABLE`. 1M 토큰당 가격: `claude-opus-5-5` 입력 4·출력 20·캐시 읽기 0.2·캐시 쓰기 5, `claude-sonnet-5-5` 2·10·0.1·2.5, `claude-haiku-5-5` 0.1·0.5·0.01·0.125, `claude-fable-5-2` 8·40·0.2·10. 표에 없는 모델은 접두어가 가장 길게 맞는 항목, 그것도 없으면 Opus 5.5 가격(비용을 낮게 잡지 않기 위해).

- [x] **Step 1: 실패하는 테스트**
  - `estimateCostUsd("claude-haiku-5-5", { input: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 1_000_000 })` → `0.6`
  - 캐시 읽기 1M(Opus 5.5) → `0.2`
  - `"claude-opus-5-5[1m]"`는 `claude-opus-5-5` 가격
  - 모르는 모델 `"x-model"`은 Opus 5.5 가격
  - `permissionModes.test.ts`: `PERMISSION_MODES`가 `["default","acceptEdits","plan","auto"]`이고 기존 테스트가 하네스 타입으로 통과
- [x] **Step 2:** `npx vitest run test/harness-pricing.test.ts` → FAIL(모듈 없음)
- [x] **Step 3:** 세 파일 구현, `permissionModes.ts`의 SDK import를 하네스 `PermissionMode`로 바꾼다(목록 밖 모드 처리는 그대로).
- [x] **Step 4:** `npm test && npm run typecheck` → PASS
- [x] **Step 5:** commit `feat: 하네스 계약 타입과 가격표`

### Task 3: 훅 지점과 분배기

**Files:**
- Create: `src/harness/hooks.ts`
- Test: `test/harness-hooks.test.ts`

**Interfaces:**
- Produces:
  - `type HookPoint = "SessionStart" | "SessionEnd" | "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "PostToolUseFailure" | "Stop" | "PreCompact" | "SubagentStop"`
  - `type HookInput` = 공통 `{ sessionId: string; cwd: string }` + 지점별: `UserPromptSubmit { prompt; source: "human" | "injected" }`, `PreToolUse { toolName; toolInput; toolUseId }`, `PostToolUse { toolName; toolInput; toolUseId; toolResult: string }`, `PostToolUseFailure { toolName; toolInput; toolUseId; error: string }`, `Stop {}`, `PreCompact { trigger: "manual" | "auto" }`, `SessionStart { source: "startup" | "resume" | "clear" | "compact" }`, `SessionEnd { reason: string }`, `SubagentStop { agentId: string }`. 판별 필드는 `point`.
  - `interface HookOutcome { block?: { reason: string }; additionalContext?: string }`
  - `interface HookHandler { run(input: HookInput, signal: AbortSignal): Promise<HookOutcome>; timeoutMs?: number }`
  - `type HookHandlers = Partial<Record<HookPoint, HookHandler>>`
  - `createHookDispatcher(onWarning: (message: string) => void): { add(handlers: HookHandlers): void; run(input: HookInput, signal: AbortSignal): Promise<HookOutcome>; timeoutMs(point: HookPoint): number | undefined }`

- [x] **Step 1: 실패하는 테스트**
  - 처리기 둘의 `additionalContext` "A","B" → 결과 `"A\n\nB"`(등록 순서)
  - 하나가 `block`이면 결과에 `block`이 있고 뒤 처리기도 부른다
  - 처리기가 던지면 나머지 결과는 살고 `onWarning`이 처리기 실패 문구로 한 번 불린다. 같은 지점에서 두 번 던져도 경고는 한 번
  - 처리기가 없는 지점은 `{}`
  - `timeoutMs`는 그 지점 처리기들 중 가장 큰 값
- [x] **Step 2:** 실행 → FAIL
- [x] **Step 3:** 구현
- [x] **Step 4:** PASS
- [x] **Step 5:** commit `feat: 하네스 훅 지점과 분배기`

### Task 4: 권한 판단

**Files:**
- Create: `src/harness/permissions.ts`
- Test: `test/harness-permissions.test.ts`

**Interfaces:**
- Consumes: `PermissionMode`, `ToolPermissionRequest`, `ToolPermissionDecision`(Task 2), 기존 `PermissionPrompter`·`PermissionDecision`(`src/types.ts`에서 `src/harness/prompts.ts`로 옮김, 이름 그대로)
- Produces:
  - `EDIT_TOOLS = ["Edit","Write","NotebookEdit"]`, `PLAN_BLOCKED_TOOLS = [...EDIT_TOOLS, "Bash"]`
  - `PLAN_MODE_DENIED_MESSAGE = "계획 모드에서는 계획만 세웁니다. submit_plan으로 계획을 내 주세요"`
  - `PLAN_MODE_CONTEXT = "지금은 계획 모드입니다. 파일을 고치지 말고 계획을 세운 뒤 submit_plan으로 내세요"`
  - `createPermissionGate(deps: { mode: () => PermissionMode; prompter: PermissionPrompter }): { decide(request: ToolPermissionRequest): Promise<ToolPermissionDecision> }` — 세션 동안 "항상 허용"한 도구·요약 키를 메모리에 둔다

- [x] **Step 1: 실패하는 테스트**
  - `plan` + `Edit` → `deny` + `PLAN_MODE_DENIED_MESSAGE`, prompter 안 부름
  - `plan` + `Bash` → deny
  - `acceptEdits` + `Write` → allow, prompter 안 부름; `acceptEdits` + `Bash` → prompter
  - `default` + prompter `"always"` → allow, 같은 도구·같은 요약 두 번째 요청은 prompter 안 부름
  - prompter `"deny"` → `deny` + "사용자가 거부했습니다"
  - `auto` + 요청 → prompter(실행기가 물어 온 경우)
- [x] **Step 2–4:** FAIL 확인, 구현, PASS
- [x] **Step 5:** commit `feat: 하네스 권한 판단`

### Task 5: 세션 기록 타입과 저장소

**Files:**
- Create: `src/harness/record/types.ts`, `src/harness/record/store.ts`
- Test: `test/harness-record-types.test.ts`, `test/harness-record-store.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  - spec 8절 표의 항목 타입 `RecordHeader`, `RecordEntry`(header 제외 항목들의 합), `parseRecordLine(line: string): RecordHeader | RecordEntry | undefined`(검증 실패면 undefined)
  - `projectKey(cwd: string): string` — 영숫자가 아닌 글자를 `-`로(`/Users/a/b.c` → `-Users-a-b-c`)
- Produces (`store.ts`):
  - `createRecordStore(deps: { configDir: string; onWarning: (m: string) => void; clock: () => Date }): RecordStore`
  - `interface RecordStore { create(header: RecordHeader): RecordWriter; open(sessionId: string, cwd: string): Promise<SessionRecord | undefined>; list(cwd: string, limit: number): Promise<RecordSummary[]>; findBySdkSessionId(): Promise<Set<string>> }`
  - `interface RecordWriter { append(entry: RecordEntry): void; flush(): Promise<void> }` — 덧붙이기를 직렬화, 실패는 경고 한 번
  - `interface SessionRecord { header: RecordHeader; entries: RecordEntry[]; runnerState?: unknown; title?: string }` — `runner_state`·`title`은 마지막 값
  - `interface RecordSummary { sessionId: string; title: string; lastModified: number; persona?: string; runnerId: string }`

- [x] **Step 1: 실패하는 테스트**(임시 폴더)
  - 머리 + `user` + `assistant` + `title`을 쓰고 `open`하면 같은 값, `title`은 마지막
  - 깨진 줄과 잘린 마지막 줄이 있어도 나머지를 읽고 경고는 파일당 한 번
  - `list`는 최신순, `limit` 적용, 머리가 깨진 파일은 빠짐
  - `findBySdkSessionId`는 머리의 `runner.state.sdkSessionId`(또는 마지막 `runner_state`) 집합
  - 쓰기 실패(폴더 권한 없음)는 던지지 않고 경고 한 번
  - `projectKey`
- [x] **Step 2–4:** FAIL, 구현, PASS
- [x] **Step 5:** CLAUDE.md 구조 표에 두 파일 추가, commit `feat: 하네스 세션 기록 저장소`

### Task 6: 모델 호출 인터페이스와 Anthropic 어댑터

**Files:**
- Create: `src/harness/model/client.ts`, `src/harness/model/anthropic.ts`
- Modify: `package.json`(`@anthropic-ai/sdk` 추가)
- Test: `test/harness-model-anthropic.test.ts`

**Interfaces:**
- Produces:
  - `interface ModelClient { structured(request: StructuredRequest): Promise<StructuredResult> }`
  - `interface StructuredRequest { model: string; system?: string; prompt: string; schema: Record<string, unknown>; maxTokens: number; signal?: AbortSignal }`
  - `interface StructuredResult { value: unknown; usage: TokenUsage; costUsd: number }`
  - `class ModelCallError extends Error { readonly reason: string; readonly costUsd: number }` — 지금 `OneShotQueryError`의 자리(`subtype` → `reason`)
  - `createAnthropicModelClient(deps: { apiKey: string; createMessage?: MessagesCreate }): ModelClient` — `createMessage` 주입으로 테스트. 기본은 `new Anthropic({ apiKey }).messages.create`

- [x] **Step 1:** context7로 `@anthropic-ai/sdk`의 구조화 출력 요청 모양을 확인하고(Task 1 Step 4 결과와 대조) 테스트를 쓴다:
  - 요청에 `model`, `max_tokens`, `system`, 사용자 메시지 `prompt`, 구조화 출력 schema가 들어간다
  - 응답 글(JSON) → `value` 객체, `usage` 네 칸(캐시 포함), `costUsd`는 `estimateCostUsd`
  - `stop_reason`이 `refusal`이거나 `max_tokens`이면 `ModelCallError`(reason 그대로, `costUsd` 포함)
  - 응답 글이 JSON이 아니면 `ModelCallError("invalid_json")`
  - `signal`이 넘겨진다
- [x] **Step 2–4:** FAIL, 구현, PASS
- [x] **Step 5:** commit `feat: 모델 호출 인터페이스와 Anthropic 어댑터`

### Task 7: one-shot 호출을 ModelClient로 바꾸기

**Files:**
- Modify: `src/persona/actions.ts`, `src/persona/memory/recorder.ts`(기록 모델), `src/persona/growth/draft.ts`, `src/persona/relationship/proposal.ts`, `src/persona/condition/create.ts`, `src/persona/bootstrap.ts`(`queryFn: OneShotQueryFn` → `modelClient: ModelClient`, `env` 인자 제거), `src/persona/create.ts`의 생성 단계만, `src/main.ts`(어댑터 만들기)
- Delete: 이 task 끝에 `runStructuredQuery`를 쓰는 곳이 `create.ts` 조사 단계뿐이면 `oneShot.ts`는 Task 12에서 지운다
- Test: 해당 `test/persona-*.test.ts`들

**Interfaces:**
- Consumes: `ModelClient`, `ModelCallError`(Task 6)
- Produces: 각 `create*Model(modelClient, onCost?)` — 첫 인자만 바뀌고 반환 타입은 그대로

- [x] **Step 1:** 각 테스트의 가짜 `queryFn`을 가짜 `ModelClient`(요청을 기록하고 정한 `value`를 돌려줌)로 바꾸고, 요청의 `model`·`schema`·`maxTokens`가 지금 상수와 같은지 assert를 더한다. 실패 경로는 `ModelCallError`로.
- [x] **Step 2:** 실행 → FAIL(타입)
- [x] **Step 3:** 호출부를 바꾼다. 시간 제한은 지금처럼 호출하는 쪽의 `AbortSignal`로. `maxTurns`·`tools: []`·`settingSources` 같은 SDK 옵션은 사라진다. `main.ts`는 `readApiKey()` 값으로 `createAnthropicModelClient`를 만들어 `openPersona`·명령에 넘긴다.
- [x] **Step 4:** `npm test && npm run typecheck` → PASS
- [x] **Step 5:** CLAUDE.md: 구조 표의 해당 줄과 규칙 "API 키를 출력하거나 파일·로그에 남기지 않습니다. 키는 SDK 하위 프로세스의 `env`와 Anthropic 클라이언트 생성자로만 넘깁니다."로 고침. commit `refactor: 인격 one-shot 호출을 ModelClient로`

### Task 8: 하네스 도구

**Files:**
- Create: `src/harness/tools.ts`
- Modify: `src/persona/growth/tools.ts`(도구 정의를 `HarnessTool`로, `createSdkMcpServer` 포장은 Task 9로 옮김)
- Test: `test/harness-tools.test.ts`, `test/persona-growth-tools.test.ts`

**Interfaces:**
- Produces:
  - `interface HarnessTool { name: string; description: string; inputSchema: Record<string, unknown>; handler(input: unknown, signal: AbortSignal): Promise<HarnessToolResult> }`, `interface HarnessToolResult { text: string; isError?: boolean }`
  - `createAskUserTool(ask: UserQuestionPrompter): HarnessTool` — 이름 `ask_user`. 검증은 `userQuestions.ts`. 취소면 "사용자가 질문에 답하지 않았습니다", 형식 오류면 "질문 형식을 읽지 못했습니다"
  - `createSubmitPlanTool(deps: { prompter: PermissionPrompter; setMode: (mode: PermissionMode) => Promise<void> }): HarnessTool` — 이름 `submit_plan`, 입력 `{ plan: string }`. `allow` → `default`, `allowAcceptEdits` → `acceptEdits`, 거절 → "사용자가 계획을 승인하지 않았습니다. 계획을 계속 다듬어 주세요"(isError 아님)
  - `createUpdateTodosTool(onUpdate: (items: TodoItem[]) => void): HarnessTool` — 이름 `update_todos`, `TodoItem = { text: string; status: "pending" | "in_progress" | "done" }`
  - `createSubmitResearchTool(schema, onSubmit: (value: unknown) => void): HarnessTool` — 이름 `submit_research`
  - 성장: `createGrowthTools(...)`가 `HarnessTool[]`을 돌려준다(이름·설명·동작 그대로)
- 각 도구 설명에 언제 쓰는지 한두 문장(예: `update_todos` — "여러 단계 작업을 시작할 때와 단계를 끝낼 때마다 할 일 목록 전체를 보낸다").

- [x] **Step 1: 실패하는 테스트**: 위 동작 각각, 잘못된 입력(`update_todos`에 status 없음) → `isError` 결과, signal abort 뒤 답이 와도 반영하지 않음(성장 도구 기존 테스트 유지)
- [x] **Step 2–4:** FAIL, 구현, PASS
- [x] **Step 5:** commit `feat: 하네스 도구(질문·계획·할 일·조사 결과)`

### Task 9: SDK 실행기

**Files:**
- Create: `src/runner/claudeSdk/events.ts`(지금 `src/events.ts`를 옮겨 `RunnerEvent`를 내게), `src/runner/claudeSdk/tools.ts`, `src/runner/claudeSdk/hooks.ts`, `src/runner/claudeSdk/runner.ts`
- Delete: `src/events.ts`, `test/events.test.ts`(→ `test/runner-claudeSdk-events.test.ts`)
- Test: `test/runner-claudeSdk-events.test.ts`, `test/runner-claudeSdk-runner.test.ts`

**Interfaces:**
- Consumes: Task 2·3·8의 타입, 지금 `Session`의 query 수명·재연결·resume·모델 목록 코드
- Produces: `createClaudeSdkRunner(deps: { queryFn: QueryFn; baseOptions: Options }): Runner` — `id: "claude-sdk"`, `limits: []`. 상태 값 `{ sdkSessionId: string }`

- [x] **Step 1: 실패하는 테스트**(가짜 `queryFn`)
  - 이벤트: 기존 `events.test.ts` 기대값을 `RunnerEvent`로 옮김. 더해서 `parent_tool_use_id`가 있는 `stream_event`·`assistant`·`user`는 `agentId`가 붙고, `Agent` 도구의 `tool_use`는 `agent_start`, 그 결과는 `agent_end`. thinking delta → `thinking_delta`. `token_usage`가 캐시 읽기·쓰기를 나눠 냄. `result` → `turn_end`(비용 없음, `usage`·`model`)
  - 구성: `open`이 넘기는 옵션에 `permissionMode: "default"`(하네스 모드 `auto`면 `"auto"`), `disallowedTools`, `harness` MCP 서버와 그 도구들이 `allowedTools`에, `systemPrompt.append`, `loadExternalSettings: false`면 `settingSources: []`, `builtinTools`면 `tools`
  - 도구 이름: `mcp__harness__ask_user` 호출 이벤트의 `name`은 `ask_user`
  - 훅: SDK `UserPromptSubmit` 입력 → `callbacks.hook`에 `{ point: "UserPromptSubmit", sessionId: <하네스 세션 id>, ... }`, `additionalContext` → SDK `hookSpecificOutput.additionalContext`, `block` → SDK `decision: "block"`·`reason`. `PreCompact` 훅의 SDK `timeout`이 분배기 `timeoutMs`
  - `canUseTool` → `callbacks.canUseTool`, `deny` → SDK `{ behavior: "deny", message }`
  - `state()`는 `system init`의 `session_id`, 바뀌면 `runner_state` 이벤트
  - `resume: { runnerId: "claude-sdk", value: { sdkSessionId: "s1" } }` → SDK `resume: "s1"`
  - `compact("짧게")` → SDK에 `/compact 짧게` 입력
  - 재연결: 기존 `session.test.ts`의 재연결 기대값
- [x] **Step 2–4:** FAIL, 구현, PASS. 훅 입력의 `sessionId`는 `RunnerOpenParams.sessionId`다(spec 5절: SDK 세션 id를 넘기지 않음). 모드가 `auto`로 바뀌면 SDK `setPermissionMode`로 반영한다.
- [x] **Step 5:** CLAUDE.md 구조 표 갱신, commit `feat: Claude SDK 실행기`

### Task 10: 하네스 세션

**Files:**
- Create: `src/harness/session.ts`
- Delete: `src/session.ts`, `test/session.test.ts`(하네스 몫 기대값은 `test/harness-session.test.ts`로)
- Test: `test/harness-session.test.ts`

**Interfaces:**
- Consumes: `Runner`(Task 2), 분배기(3), 권한 판단(4), 기록 저장소(5), 하네스 도구(8), `estimateCostUsd`
- Produces: `class HarnessSession` — `onEvent(listener: (e: HarnessEvent) => void)`, `start()`, `send(text: string)`, `interrupt()`, `setModel(model)`, `listModels()`, `setPermissionMode(mode)`, `compact(instruction?)`, `replace(resume?: string)`, `close()`, `readonly sessionId`. 생성자 deps: `{ runner, cwd, records: RecordStore, prompter, askUser?, hookHandlers: HookHandlers[], extraTools: () => HarnessTool[], systemAppend, persona?, initialMode, initialTotalUsd, newSessionId?: () => string, onWarning }`

- [x] **Step 1: 실패하는 테스트**(가짜 `Runner`: 받은 `open` 인자를 기록하고 정한 `RunnerEvent` 목록을 낸다)
  - `start` → 기록 머리(`runner.id`, `persona`, `cwd`), `session_start`
  - `send` → `user` 항목(`source: "human"`)·`input` 이벤트, 첫 입력이면 `title`
  - 실행기의 `text_delta` 여러 개 + `turn_end` → `assistant` 항목 하나(합친 글), `turn_end` 항목, `turn_result`의 `costUsd`가 가격표 값, `totalCostUsd` 누적
  - `agentId` 있는 이벤트는 기록 항목에도 `agentId`
  - `tool_start`/`tool_end` → `tool_call`/`tool_result`(결과 글 앞 4,000자)
  - 턴 중 `send`는 보관했다가 `turn_end` 뒤 보냄
  - `setPermissionMode("plan")` → `permission_mode` 이벤트, 다음 `UserPromptSubmit` 훅 결과에 `PLAN_MODE_CONTEXT`
  - `open` 인자의 `config.tools`에 `ask_user`·`submit_plan`·`update_todos`와 `extraTools()`, `disabledBuiltinTools`에 세 내장 도구
  - `update_todos` 처리 → `todo_update` 이벤트
  - `runner_state` 이벤트 → `runner_state` 항목
  - `replace("s1")` → 기록을 열어 `history` 이벤트(항목들)와 `resume` 상태로 `open`. 실행기 id가 다르면 `error` "이 대화는 다른 실행기에서 만들어져 이어갈 수 없어요"
  - `compact()` → 실행기 `compact`
- [x] **Step 2–4:** FAIL, 구현, PASS
- [x] **Step 5:** commit `feat: 하네스 세션`

### Task 11: 인격 런타임과 기억을 하네스 쪽으로

**Files:**
- Modify: `src/persona/runtime.ts`(`hooks` → `hookHandlers: HookHandlers`), `src/persona/memory/segment.ts`, `src/persona/memory/recorder.ts`(`readMessages` → `readEntries: (sessionId, cwd) => Promise<RecordEntry[]>`), `src/persona/bootstrap.ts`(기본 `readEntries`는 `RecordStore.open`), `src/sessionHistory.ts`(SDK 메시지 해석 함수는 Task 12 옮기기에서만 쓰도록 남기고, 화면 줄 만들기는 기록 항목 기준 `historyLines(entries)`), `src/sessionList.ts`(`RecordStore.list`)
- Test: `test/persona-runtime.test.ts`, `test/persona-memory-segment.test.ts`, `test/persona-memory-recorder.test.ts`, `test/sessionHistory.test.ts`, `test/sessionList.test.ts`

**Interfaces:**
- Consumes: `HookInput`·`HookHandlers`(3), `RecordEntry`(5)
- Produces: `PersonaRuntime.hookHandlers`, `buildSegment(entries: readonly RecordEntry[], cursor: string | null, ...)`(나머지 인자 그대로, `lastUuid` → `lastId`), `historyLines(entries: readonly RecordEntry[], limit?)`, `loadSessionList({ cwd, records, limit })`

- [x] **Step 1:** 테스트 입력을 SDK 메시지에서 기록 항목으로 바꾸고 기대값은 그대로 둔다. 런타임 테스트는 SDK 훅 입력 대신 `HookInput`. 거르기: `agentId` 있는 항목, `source: "injected"` 입력 제외. 커서가 항목 id일 때 그다음부터 읽는지.
- [x] **Step 2–4:** FAIL, 구현, PASS. 런타임의 `PreCompact` 처리기는 `timeoutMs`를 지금 대기 상수 + 여유로.
- [x] **Step 5:** CLAUDE.md 갱신, commit `refactor: 인격 런타임·기억·세션 목록이 하네스 기록을 읽게`

### Task 12: 기존 세션 옮기기

**Files:**
- Create: `src/harness/record/migrate.ts`
- Test: `test/harness-record-migrate.test.ts`(고정 SDK JSONL 파일을 `test/fixtures/sdk-sessions/`에)

**Interfaces:**
- Consumes: `RecordStore`(5), SDK 메시지 해석(`sessionHistory.ts`에 남긴 함수)
- Produces: `migrateSdkSessions(deps: { claudeProjectsDir: string; configDir: string; records: RecordStore; findPersona: (sessionId: string) => Promise<string | undefined>; onWarning }): Promise<{ migrated: number; skipped: number; failed: number }>`, 표시 파일 `<configDir>/sessions/.migrated.json` = `{ files: Record<sdkSessionId, { lastUuid: string }> }`

- [x] **Step 1: 실패하는 테스트**
  - `entrypoint: "sdk-ts"` 파일만 옮기고 `cli`는 건너뜀
  - 옮긴 기록: 세션 id = SDK 세션 id, 항목 id = SDK uuid, 머리 `runner: { id: "claude-sdk", state: { sdkSessionId } }`, `migratedFrom: "claude-sdk"`, cwd는 SDK 메시지의 `cwd`
  - `findBySdkSessionId`에 있는 id는 건너뜀
  - 두 번 돌리면 두 번째는 0개
  - 옮긴 뒤 SDK 파일에 줄이 늘면 새 줄만 이어 붙임
  - 깨진 파일 하나는 `failed`에 세고 나머지는 옮김, 표시 파일에 그 파일을 적지 않음
  - 서브에이전트 메시지(`isSidechain`)는 `agentId`를 붙여 옮김
- [x] **Step 2–4:** FAIL, 구현, PASS
- [x] **Step 5:** commit `feat: 앱 SDK 세션을 하네스 기록으로 옮기기`

### Task 13: 인격 만들기 조사 단계

**Files:**
- Modify: `src/persona/create.ts`, `src/commands.ts`(필요한 deps)
- Delete: `src/persona/oneShot.ts`
- Test: `test/persona-create.test.ts`

**Interfaces:**
- Consumes: `Runner`(9), `createSubmitResearchTool`(8)
- Produces: `CreatePersonaDeps`에서 `queryFn` 제거, `runner: Runner`, `modelClient: ModelClient` 추가

- [x] **Step 1:** 조사 테스트를 가짜 `Runner`로: `open` 구성이 `builtinTools: ["WebSearch","WebFetch"]`, `loadExternalSettings: false`, 도구 `submit_research`; 가짜 실행기가 `submit_research` 처리기를 부르면 그 값으로 다음 단계; 도구 호출 15번이나 추정 비용 $0.5를 넘으면 `interrupt`하고 지금 실패 문구
- [x] **Step 2–4:** FAIL, 구현, PASS
- [x] **Step 5:** commit `refactor: 인격 만들기 조사를 실행기 세션으로`

### Task 14: 화면과 조립

**Files:**
- Modify: `src/ui/plain.ts`, `src/ui/ink/App.tsx`, `src/ui/ink/transcript.ts`, `src/ui/ink/TranscriptView.tsx`, `src/ui/ink/index.tsx`, `src/ui/runOptions.ts`, `src/commands.ts`(`Session` → `HarnessSession`, `/compact`는 `session.compact`), `src/main.ts`(실행기·기록 저장소·하네스 세션 조립, 시작 때 `migrateSdkSessions` 백그라운드), `src/config.ts`(성장 도구 `allowedTools` 제거 — 실행기가 한다)
- Delete: `src/types.ts`의 `UiEvent`(남은 타입은 `src/harness/`로 옮긴 뒤 파일 삭제)
- Test: `test/ink-transcript.test.ts`, `test/ui-plain.test.ts`, `test/main.test.ts`, `test/commands.test.ts`, `test/config.test.ts`

**Interfaces:**
- Consumes: `HarnessEvent`(2), `HarnessSession`(10), `migrateSdkSessions`(12)

- [x] **Step 1: 실패하는 테스트**
  - 리듀서: `agentId` 있는 `tool_start`는 메인 도구 줄로 그리지 않고 그 서브에이전트 묶음 줄(`agent_start`의 설명 아래 들여쓰기)로
  - `history` 항목들 → 지금 화면 줄과 같은 결과(사용자·응답 마크다운·도구 요약)
  - `todo_update`는 지금 단계에서 한 줄 요약("할 일 3개 중 1개 완료")으로
  - `/resume` 목록이 하네스 기록에서 오고, 옮기기가 끝나지 않았으면 "이전 대화를 옮기는 중이에요" 줄
  - `/compact 지시`가 `session.compact("지시")`를 부름
- [x] **Step 2–4:** FAIL, 구현, PASS
- [x] **Step 5:** CLAUDE.md 구조 표 전체 점검(옮긴·지운 파일), commit `refactor: 화면이 하네스 세션과 이벤트만 보게`

### Task 15: 경계 검증과 마무리

- [x] **Step 1:** `rg -l "@anthropic-ai/claude-agent-sdk" src | rg -v "^src/runner/claudeSdk/"` → 출력 없음
- [x] **Step 2:** `npm test && npm run typecheck && npm run build` → 통과
- [ ] **Step 3:** (사용자 확인 대기) 실제 실행 확인(`npm run dev -- --persona <인격>`): 대화 한 턴, 도구 권한 질문, 계획 모드에서 `submit_plan` 승인, `ask_user` 질문, 서브에이전트 한 번, `/resume`으로 옮긴 예전 세션 이어가기, `/compact`. 확인 결과를 `docs/suberpowers/notes/probe-results.md` 경계 probe 절 끝에 적는다
- [x] **Step 4:** `docs/architecture/boundary-inventory.md`의 각 줄 "경계에서의 자리"를 "완료(파일)"로 고치고, `docs/roadmap.md` 1단계에 경계 만들기 완료를 적는다
- [x] **Step 5:** commit `docs: 경계 만들기 완료 기록`
