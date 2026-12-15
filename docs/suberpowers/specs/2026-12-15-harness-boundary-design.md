# 경계와 하네스 코어 설계 (spec 1/3)

로드맵 1단계(GUI)의 첫 spec이다. 순서는 (1) 경계와 하네스 코어(이 문서) → (2) 하네스 저장소와 가져오기 → (3) GUI다. 결정의 근거는 `docs/architecture/layers.md`(결정 절)와 `docs/architecture/boundary-inventory.md`에 있다.

## 1. 목적

지금 앱은 Claude Agent SDK 위에 얹혀 있다. 화면 이벤트, 세션 목록, 기억 기록, 인격 훅, 질문·계획 승인이 SDK 타입과 SDK 기록에 직접 기대고 있다. 이 spec은 하네스와 실행기 사이에 ① 루프 경계를 만들어, SDK를 "① 계약을 구현하는 실행기 하나"로 내린다.

### 성공 기준

- 화면, 인격 런타임, 기억 기록기, 세션 목록이 `@anthropic-ai/claude-agent-sdk`를 import하지 않는다. SDK를 import하는 곳은 `src/runner/claudeSdk/` 아래뿐이다(성장 도구의 MCP 서버 포장도 여기로 옮긴다).
- 세션 기록은 하네스가 쓰고 읽는다. 세션 목록, 이전 대화, 기억 기록이 하네스 기록만 읽는다.
- 앱이 예전에 만든 SDK 세션이 처음 켤 때 하네스 기록으로 옮겨지고, 이어가기·기억·관계가 끊기지 않는다.
- 질문, 계획 승인, 할 일이 하네스 도구로 동작하고, SDK 내장 도구(`AskUserQuestion`·`ExitPlanMode`·`TodoWrite`)는 꺼진다.
- 루프가 필요 없는 인격 호출(대상 판단, 행동 반응, 기억 기록, 컨디션 시트, 단계 서술, 성장 초안)이 실행기를 거치지 않고 모델 호출 인터페이스로 간다.
- 서브에이전트의 도구 줄이 메인 대화에 섞이지 않는다(이벤트에 소속이 있다).
- 터미널판이 지금 쓰는 기능 그대로 동작한다. 사용자의 Claude Code 설정(CLAUDE.md, 훅, 플러그인, MCP, 권한 규칙)도 지금처럼 적용된다. 이것을 앱 저장소로 옮기는 일은 spec 2다.
  - 하나만 달라진다: 권한 질문의 "항상 허용"이 Claude Code 설정 파일에 쓰이지 않고 이번 세션 동안만 기억된다(6절). 저장되는 규칙은 spec 2에서 하네스 권한 규칙으로 생긴다.

### 이 spec에 넣지 않는 것

- 앱 전용 하네스 저장소, 룰북을 하네스가 직접 읽기, 사용자 훅을 하네스가 실행하기, 하네스 권한 규칙, 프로젝트 신뢰, 가져오기: spec 2. 그때까지 SDK 실행기는 지금처럼 `settingSources: ["user", "project", "local"]`로 Claude Code 설정을 읽는다.
- GUI: spec 3.
- 자체 루프, 다른 provider: 5단계.
- Claude Code CLI 세션 가져오기: spec 2(가져오기 화면).

### 결정 사항 요약

| 항목 | 결정 | 근거 |
|---|---|---|
| ① 인터페이스 | 하네스가 요구하는 계약(`Runner`). SDK 표면을 옮겨 적지 않는다 | layers.md |
| 이벤트 | `UiEvent`를 하네스 이벤트 `HarnessEvent`로 다시 정의. SDK 타입 없음 | 목록 1·2 |
| 세션 기록 | 하네스가 JSONL로 쓴다. SDK 기록은 실행기 상태로만 남는다 | layers.md |
| 세션 id | 새 세션은 하네스가 만든 UUID. 옮긴 세션은 SDK 세션 id를 그대로 쓴다 | 기억·관계 파일이 세션 id로 묶여 있다 |
| 기억 커서 | 하네스 기록 항목 id. 옮긴 항목은 SDK 메시지 uuid를 id로 쓴다 | 기존 커서가 그대로 이어진다 |
| 제품 기능 도구 | 질문·계획·할 일은 하네스 도구 | layers.md |
| 권한 모드 | 하네스 상태. SDK는 `default`로 돌리고 하네스가 권한 콜백에서 판단한다. `auto`(분류기 판단)만 실행기 기능으로 넘긴다 | 모드 의미를 실행기와 떼어 놓는다. 분류기는 실행기가 가진 기능이다 |
| 훅 지점 | Claude Code 훅 이벤트 목록 기준. 인격 런타임은 하네스 훅 지점에 붙는다 | layers.md |
| one-shot | 모델 호출 인터페이스 `ModelClient` + Anthropic 어댑터(`@anthropic-ai/sdk`) | layers.md, 크레딧 확인 |
| 비용 | 하네스가 토큰 × 가격표로 추정한다. SDK `total_cost_usd`는 쓰지 않는다 | 실행기마다 같은 방식이어야 한다. 확정값 대조는 GUI spec |

## 2. 구조

```
src/
  harness/
    events.ts        HarnessEvent 타입 (I/O 없음)
    runner.ts        Runner 계약 타입 (I/O 없음)
    tools.ts         HarnessTool 타입, 질문·계획·할 일 도구 정의
    hooks.ts         훅 지점 타입과 분배기 (I/O 없음)
    permissions.ts   권한 모드 상태와 판단 (I/O 없음)
    pricing.ts       가격표 기본값, 토큰 → 추정 비용 (I/O 없음)
    session.ts       하네스 세션: 실행기 열기·입력·중단·모델·모드·압축·교체, 기록 쓰기, 이벤트 내보내기
    record/
      types.ts       기록 항목 타입·검증 (I/O 없음)
      store.ts       <앱 설정 폴더>/sessions/ 읽기·쓰기, 목록
      migrate.ts     SDK 세션 → 하네스 기록 옮기기
    model/
      client.ts      ModelClient 계약 (I/O 없음)
      anthropic.ts   Anthropic 어댑터
  runner/
    claudeSdk/
      runner.ts      Runner 구현 (query 수명, 재연결, resume)
      events.ts      SDK 메시지 → RunnerEvent (지금 src/events.ts를 옮겨 고침)
      tools.ts       HarnessTool → in-process MCP 서버
      hooks.ts       SDK hooks → 하네스 훅 지점
```

지금 파일의 행선지:

| 지금 | 행선지 |
|---|---|
| `src/types.ts` | `harness/events.ts`·`harness/runner.ts`로 나뉜다. 권한 요청·질문 타입은 `harness/`에 남는다 |
| `src/events.ts` | `runner/claudeSdk/events.ts` |
| `src/session.ts` | 하네스 몫은 `harness/session.ts`, SDK 몫(query·resume·재연결·`/compact` 문자열)은 `runner/claudeSdk/runner.ts` |
| `src/sessionList.ts`, `src/sessionHistory.ts` | 하네스 기록을 읽도록 고친다. 메시지 거르기 함수는 기록 항목 기준으로 바뀐다 |
| `src/persona/oneShot.ts` | 없어진다. 호출하는 곳은 `ModelClient`를 받는다 |
| `src/persona/runtime.ts` | SDK `HookCallback` 대신 하네스 훅 처리기를 낸다 |
| `src/persona/memory/segment.ts`, `recorder.ts` | 하네스 기록 항목을 읽는다 |
| `src/persona/growth/tools.ts` | 도구 정의는 `HarnessTool`로 남고, MCP 서버 포장은 실행기가 한다 |
| `src/persona/create.ts` | 조사 단계는 제한된 구성으로 연 실행기 세션(결과는 하네스 도구 `submit_research`로 받음), 생성 단계는 `ModelClient` |

## 3. ① 루프 경계: `Runner` 계약

```ts
interface Runner {
  readonly id: string;                       // "claude-sdk"
  readonly limits: RunnerLimit[];            // 이 실행기가 못 지키는 계약 항목(제한 실행기용). SDK 실행기는 빈 목록
  open(params: RunnerOpenParams): RunnerSession;
}

interface RunnerOpenParams {
  cwd: string;
  model?: string;
  config: RunnerConfig;
  resume?: RunnerState;                      // 이 실행기가 앞서 돌려준 상태
  callbacks: RunnerCallbacks;
}

interface RunnerConfig {
  systemAppend: string;                      // 인격 소개 등. spec 2에서 룰북도 여기로
  tools: HarnessTool[];                      // 하네스 도구(질문·계획·할 일·성장)
  mcpServers: Record<string, McpServerSpec>; // spec 2에서 채움. spec 1은 빈 객체
  disabledBuiltinTools: string[];            // 하네스 도구와 겹치는 실행기 내장 도구
  builtinTools?: string[];                   // 있으면 이 내장 도구만 쓴다(인격 만들기 조사: WebSearch·WebFetch)
  loadExternalSettings: boolean;             // spec 1 동안만: 본 대화는 true(Claude Code 설정 읽기), 조사 세션은 false. spec 2에서 없어진다
}

interface RunnerCallbacks {
  canUseTool(request: ToolPermissionRequest): Promise<ToolPermissionDecision>;
  hook(point: HookPoint, input: HookInput): Promise<HookOutcome>;
}

interface RunnerSession {
  readonly events: AsyncIterable<RunnerEvent>;
  send(input: UserInput): void;              // 한 번에 한 턴. 턴 중 입력 보관은 하네스 세션이 한다
  interrupt(): Promise<void>;
  compact(instruction?: string): Promise<void>;
  setModel(model: string): Promise<void>;
  listModels(): Promise<ModelOption[]>;
  state(): RunnerState | undefined;          // 이어가기에 필요한 실행기 상태. SDK: { sdkSessionId }
  close(): Promise<void>;
}
```

- `RunnerState`는 실행기 id와 실행기가 정한 JSON 값이다. 하네스는 내용을 해석하지 않고 세션 기록 머리에 저장했다가 같은 실행기의 `resume`으로 돌려준다.
- `RunnerEvent`는 `HarnessEvent` 중 실행기가 내는 부분(4절)이다. 하네스 세션이 기록 쓰기·비용 계산·인격 표시를 더해 화면에 `HarnessEvent`를 낸다.
- SDK 실행기의 구성 옮기기:
  - `systemAppend` → `systemPrompt: { type: "preset", preset: "claude_code", append }`
  - `tools` → 연결마다 새 `createSdkMcpServer`(서버 이름 `harness`). 이 도구들은 `allowedTools`에 넣어 SDK 권한 질문 없이 처리기가 직접 다룬다(처리기 안에서 필요하면 하네스가 사용자에게 묻는다)
  - `disabledBuiltinTools` → `disallowedTools`
  - 권한 모드는 SDK `default`, 하네스 모드가 `auto`일 때만 SDK `auto`. `canUseTool`은 `callbacks.canUseTool`로 잇는다
  - `builtinTools` → `tools`, `loadExternalSettings: false` → `settingSources: []`
  - SDK hooks는 5절의 지점마다 `callbacks.hook`으로 잇는다
  - `settingSources`는 spec 1에서 지금 값 그대로

## 4. 하네스 이벤트

`src/types.ts`의 `UiEvent`를 대신한다. SDK 타입을 import하지 않는다.

| 이벤트 | 필드 | 내는 곳 | 지금과 다른 점 |
|---|---|---|---|
| `session_start` | `sessionId`, `runner`, `model` | 하네스 | `apiKeySource` 뺌 |
| `history` | `entries: RecordEntry[]` | 하네스 | 미리 꾸민 줄 대신 기록 항목. 화면이 그린다 |
| `input` | `entryId`, `text`, `source: "human" \| "injected"` | 하네스 | 새로. 서브에이전트 보고·작업 알림은 `injected`. SDK 실행기에서는 주입 입력을 기록하지 않음(SDK가 내부에서 처리) |
| `text_delta` | `text`, `agentId?` | 실행기 | 서브에이전트 소속 |
| `thinking_delta` | `text`, `agentId?` | 실행기 | 새로 |
| `tool_start` | `toolUseId`, `name`, `summary`, `input`, `agentId?` | 실행기 | 소속 |
| `tool_end` | `toolUseId`, `isError`, `summary`, `resultText?`, `agentId?` | 실행기 | 소속. `summary`는 화면용 한 줄, `resultText`는 기록용 결과 글(앞 4,000자) |
| `agent_start` | `agentId`(부른 도구의 `toolUseId`), `description`, `agentType` | 실행기 | 새로 |
| `agent_end` | `agentId`, `isError` | 실행기 | 새로 |
| `todo_update` | `items: { text, status }[]` | 하네스(할 일 도구) | 새로 |
| `token_usage` | `input`, `cacheRead`, `cacheWrite`, `output`(턴 누계, 받는 중이면 추정) | 실행기 | 캐시 토큰을 나눔(비용 추정용) |
| `turn_result` | `usage`, `model`, `costUsd`(추정), `totalCostUsd`, `isError`, `errorMessage?` | 하네스 | 비용을 하네스가 계산. 실행기 `turn_end`의 `usageByModel`(모델별 사용량, 서브에이전트·압축 포함)이 있으면 모델별 가격 + 웹 검색 요청당 $0.01, 없으면 `usage`×`model` 가격 |
| `permission_mode` | `mode: PermissionMode`(하네스 타입) | 하네스 | SDK 타입 아님 |
| `compact_start` / `compact_done` / `compact_failed` | 지금과 같음 | 실행기 | — |
| `error` | `message` | 둘 다 | — |
| `session_closed` | `sessionId`, `totalCostUsd`, `resumable` | 하네스 | `resumable`: 기록 파일이 만들어진 세션만 이어가기 안내 |

- `PermissionMode`는 하네스 타입 `"default" | "acceptEdits" | "plan" | "auto"`다. 문구·순환은 지금 `permissionModes.ts`를 따른다.
- 인격 표시(기분·행동 줄)는 지금처럼 런타임 구독으로 따로 받는다. 이벤트로 합치는 일은 GUI spec에서 정한다.

## 5. 훅 지점

```ts
type HookPoint =
  | "SessionStart" | "SessionEnd" | "UserPromptSubmit"
  | "PreToolUse" | "PostToolUse" | "PostToolUseFailure"
  | "Stop" | "PreCompact" | "SubagentStop";

interface HookOutcome { block?: { reason: string }; additionalContext?: string }
```

- 이름은 Claude Code 훅 이벤트 이름을 그대로 쓴다. spec 2에서 사용자 훅을 같은 지점에 붙이기 위해서다.
- `harness/hooks.ts`의 분배기는 지점마다 처리기 목록을 등록 순서대로 부르고, 결과를 합친다. 하나라도 `block`이면 막고, `additionalContext`는 이어 붙인다. 처리기가 던지면 그 처리기만 실패로 보고 경고를 한 번 내고 나머지를 계속한다(지금 런타임의 예외 격리와 같음).
- 인격 런타임은 지금 쓰는 지점(`UserPromptSubmit`·`PostToolUse`·`PostToolUseFailure`·`Stop`, 기억이 있으면 `PreCompact`·`SessionEnd`)에 처리기를 등록한다. 시간 제한(`PreCompact` 대기)은 처리기가 갖고, SDK 실행기는 SDK 훅 `timeout`에 그 값을 넣는다.
- 훅 입력은 하네스 타입이다: 공통 `sessionId`(하네스 세션 id), `cwd`, 지점별 필드(`prompt`, `toolName`·`toolInput`·`toolResult`, `trigger`). SDK 세션 id는 넘기지 않는다.

## 6. 권한

- 권한 모드는 하네스 세션 상태다. 판단은 `harness/permissions.ts`:
  - `auto`: 실행기의 분류기에 맡긴다. 실행기가 물어 오면(분류기가 애매하다고 본 경우) 사용자에게 묻기. 분류기가 없는 실행기는 `limits`에 적고 `default`처럼 동작한다
  - `acceptEdits`: 편집 도구(`Edit`·`Write`·`NotebookEdit`) 허용, 나머지는 사용자에게 묻기
  - `plan`: 편집 도구와 `Bash`는 거절("계획 모드에서는 계획만 세웁니다. `submit_plan`으로 계획을 내 주세요"), 읽기 도구는 실행기 기본대로
  - `default`: 사용자에게 묻기
- 하네스 도구는 권한 판단을 거치지 않는다(처리기가 필요하면 직접 묻는다).
- "항상 허용"은 spec 1에서는 이번 세션 동안만 기억한다. 규칙 저장은 spec 2(하네스 권한 규칙). 지금은 SDK가 Claude Code 설정 파일에 쓰는데, 앱이 다른 CLI 설정 파일에 쓰지 않는다는 원칙에 따라 여기서 끊는다.
- 계획 모드 안내는 `UserPromptSubmit` 지점에서 하네스가 맥락으로 더한다("지금은 계획 모드입니다. 파일을 고치지 말고 계획을 세운 뒤 `submit_plan`으로 내세요").

## 7. 하네스 도구

`HarnessTool`은 `{ name, description, inputSchema(JSON Schema), handler(input, signal) → { text, isError? } }`다. 실행기는 이름 앞에 자기 규칙의 접두어를 붙일 수 있고(SDK: `mcp__harness__`), 이벤트의 `name`은 실행기가 접두어를 떼서 낸다.

| 도구 | 입력 | 처리 | 대신하는 SDK 내장 도구 |
|---|---|---|---|
| `ask_user` | 질문 1~4개(질문, 꼬리표, 선택지, 복수 선택) | 화면의 질문 창. 답을 글로 돌려준다. 취소면 "사용자가 질문에 답하지 않았습니다" | `AskUserQuestion` |
| `submit_plan` | `plan`(마크다운) | 화면의 계획 승인. 승인하면 모드를 `default`로(또는 "승인하고 편집 자동 허용"이면 `acceptEdits`), 거절이면 지금 문구 | `ExitPlanMode` |
| `update_todos` | 항목 목록(`text`, `status: pending \| in_progress \| done`) | 세션의 할 일 목록을 통째로 바꾸고 `todo_update`를 낸다 | `TodoWrite`(과 같은 역할의 작업 도구) |
| `submit_research` | 조사 결과(지금 `RESEARCH_SCHEMA`) | 인격 만들기 조사 세션에서만 넣는다. 입력을 받아 두고 세션을 끝낸다 | — (지금은 SDK 구조화 출력) |
| 성장 도구 2개 | 지금과 같음 | 지금과 같음 | — |

- 입력 검증은 지금 `userQuestions.ts`를 쓴다.
- 질문·계획·할 일 도구 설명에는 언제 쓰는지를 적는다(실행기 내장 도구 설명이 하던 몫).

- 인격 만들기 조사 세션의 한도(지금 도구 호출 15번, $0.5)는 하네스가 이벤트를 세어 넘으면 `interrupt`한다. 조사 세션은 세션 기록을 쓰지 않는다.

## 8. 세션 기록

### 위치와 형식

- `<앱 설정 폴더>/sessions/<프로젝트 키>/<세션 id>.jsonl`. 프로젝트 키는 cwd 절대 경로를 SDK와 같은 방식(영숫자가 아닌 글자를 `-`로)으로 바꾼 것이다.
- 첫 줄은 머리 항목, 그 뒤는 항목을 일어난 순서대로 붙인다. 쓰기는 덧붙이기만 한다.

| 항목 `type` | 필드 |
|---|---|
| `header` | `version: 1`, `sessionId`, `cwd`, `createdAt`, `persona?`, `runner: { id, state? }`, `migratedFrom?: "claude-sdk"` |
| `runner_state` | `state` (실행기 상태가 바뀔 때. 마지막 값이 유효) |
| `user` | `id`, `at`, `text`, `source: "human" \| "injected"` (SDK 실행기에서는 주입 입력을 기록하지 않음. SDK가 내부에서 처리) |
| `assistant` | `id`, `at`, `text`, `agentId?` |
| `tool_call` | `id`, `at`, `toolUseId`, `name`, `input`, `agentId?` |
| `tool_result` | `id`, `at`, `toolUseId`, `isError`, `text`(앞 4,000자), `agentId?` |
| `compact` | `id`, `at`, `trigger`, `preTokens`, `postTokens?` |
| `turn_end` | `id`, `at`, `model`, `usage`, `costUsd`, `isError` |
| `title` | `title` (첫 사용자 입력 앞부분. 마지막 값이 유효) |

- 생각(thinking)은 기록하지 않는다(화면에만 흐른다).
- 기록 쓰기 실패는 턴을 멈추지 않는다. 경고를 한 번 내고 이후 쓰기를 계속 시도한다.
- 깨진 줄은 읽을 때 건너뛰고, 그 파일에서 처음 한 번만 경고한다.

### 읽는 곳

- 세션 목록: `listRecords(cwd)` → 최신순, 제목, 마지막 시각, 인격.
- 이전 대화: `history` 이벤트로 항목을 넘기고 화면이 그린다(지금처럼 마지막 100줄 기준).
- 기억 구간: `segment.ts`가 `SessionMessage` 대신 기록 항목을 받는다. 커서는 항목 `id`. 거르기 규칙(서브에이전트 항목, `injected` 입력, 압축 요약 제외)은 지금과 같다.

### 이어가기

- `/resume`은 하네스 기록을 고른다. 머리의 `runner.id`가 지금 실행기와 같고 상태가 있으면 그 상태로 `resume`한다.
- 실행기가 다르거나 상태가 없으면 이 spec에서는 이어가기를 막고 "이 대화는 다른 실행기에서 만들어져 이어갈 수 없어요"를 보인다. 기록으로 다시 채워 이어가기는 자체 루프 단계에서 한다.

## 9. 기존 세션 옮기기

- 처음 켤 때(옮기기 표시 파일 `<앱 설정 폴더>/sessions/.migrated.json`이 없거나 새 파일이 있을 때) `~/.claude/projects/*/*.jsonl` 중 첫 메시지의 `entrypoint`가 `sdk-ts`인 파일을 옮긴다.
- 이미 하네스 기록이 있는 SDK 세션(어느 기록 머리의 `runner.state.sdkSessionId`가 그 id)은 건너뛴다. 새 구조에서 SDK 실행기가 만든 SDK 기록도 `sdk-ts`이기 때문이다.
- 옮긴 기록: 세션 id = SDK 세션 id, 항목 id = SDK 메시지 uuid, 머리 `runner: { id: "claude-sdk", state: { sdkSessionId } }`, `migratedFrom: "claude-sdk"`. 메시지 변환은 지금 `sessionHistory.ts`·`segment.ts`의 해석을 그대로 쓴다. 인격은 같은 세션 id를 등록한 인격의 기억 파일에서 찾고, 없으면 비운다.
- 표시 파일에는 옮긴 SDK 파일마다 마지막 uuid를 적는다. 옮긴 뒤 SDK 파일이 더 길어졌으면(예전 안정판으로 이어 쓴 경우) 뒤를 이어 붙인다.
- 새로 옮기는 기록은 `<id>.jsonl.tmp`에 다 쓴 뒤 rename하고, 이어 붙이기는 쓰기 한 번으로 붙인다. 기억 따라잡기 등 다른 읽기가 반쯤 쓴 기록을 보지 않는다. `--persona`의 기억 따라잡기는 옮기기가 끝난 뒤에 시작한다.
- 표시 파일은 캐시도 둔다: 옮긴 SDK 파일의 크기·수정 시각·cwd·하네스 주인 여부, 하네스 기록 파일별 SDK 세션 id(크기·수정 시각과 함께). 시작 때 바뀐 파일만 읽고, 캐시가 없거나 깨졌으면 전체를 읽는다.
- 옮기기는 백그라운드로 돌고, 끝나기 전에 연 `/resume`은 "이전 대화를 옮기는 중이에요"와 함께 이미 옮긴 것만 보인다. 파일 하나가 실패하면 그 파일만 건너뛰고 다음 시작 때 다시 시도한다.
- SDK 파일은 건드리지 않는다.

## 10. 모델 호출 인터페이스

```ts
interface ModelClient {
  structured(request: {
    model: string;
    system?: string;
    prompt: string;
    schema: JsonSchema;
    maxTokens: number;
    signal?: AbortSignal;
  }): Promise<{ value: unknown; usage: TokenUsage; costUsd: number }>;
}
```

- Anthropic 어댑터는 `@anthropic-ai/sdk`의 Messages API와 구조화 출력(JSON schema)을 쓴다. 정확한 요청 모양은 구현 때 공식 문서로 확인한다.
- 값 검증은 지금처럼 호출하는 쪽(`recordPrompt.ts` 등)이 `unknown`에서 좁힌다.
- 비용은 `pricing.ts`로 계산해 지금처럼 누적 비용에 더한다.
- API 키: 지금은 SDK 하위 프로세스 env로만 넘긴다. 어댑터는 같은 프로세스에서 `new Anthropic({ apiKey })`로 받는다. 출력·파일·로그에 남기지 않는 규칙은 그대로이고, CLAUDE.md 규칙 문구를 이에 맞게 고친다.

## 11. 하네스 세션

`harness/session.ts`의 `HarnessSession`이 지금 `Session`의 화면 쪽 API를 그대로 낸다: `onEvent`, `start`, `send`, `interrupt`, `setModel`, `listModels`, `setPermissionMode`, `compact(instruction?)`, `replace(resume?)`, `close`. 화면은 이것만 본다.

하는 일:
- 실행기를 열고 이벤트를 받아 기록을 쓰고, 비용을 계산하고, `HarnessEvent`로 내보낸다.
- 턴 중 입력 보관(지금 `BUSY_MESSAGE` 동작), 재연결 뒤 대기 입력 취소.
- 권한 콜백(6절)과 훅 분배(5절)를 실행기에 넘긴다.
- 실행기 상태가 바뀌면 `runner_state` 항목을 쓴다. SDK 실행기의 상태는 `{ sdkSessionId, modelUsage? }`이고, `modelUsage`는 마지막 result의 모델별 누적값(이어가기 뒤 첫 턴 비용 차이의 기준)이다.
- 실행기가 보고한 모델(`model_reported`)은 상태 줄·`/model`에 보이고, 재연결·교체 때 실행기에 넘기는 모델은 사용자가 요청한 모델이다.
- Stop 훅을 부르기 전에 본 대화의 모은 글을 기록한다(Stop이 `turn_end`보다 먼저 온다).
- `replace`는 옮겼는지(boolean)를 돌려주고, start·replace에 교체 세대를 두어 늦게 끝난 교체는 연결을 열지 않는다.
- `/compact`는 `RunnerSession.compact`로 부른다(명령 문자열을 만드는 것은 SDK 실행기 몫).

## 12. 에러 처리

| 상황 | 동작 |
|---|---|
| 실행기 연결이 끊김 | 지금 재연결 규칙 그대로(실행기 안). 다시 열 때 `state()`로 이어간다 |
| 훅 처리기 예외 | 그 처리기만 실패, 경고 한 번, 턴 계속 |
| 하네스 도구 처리기 예외 | 도구 결과 `isError: true`와 사유 |
| 기록 쓰기 실패 | 경고 한 번, 턴 계속 |
| 옮기기 실패 | 파일 단위로 건너뛰고 다음 시작에 다시 |
| `ModelClient` 실패·시간 초과 | 지금 one-shot 실패와 같게(호출하는 쪽 규칙 그대로) |
| 실행기 상태 없는 이어가기 | 8절 문구 |

## 13. 테스트

- 하네스 세션은 가짜 `Runner`(이벤트 목록을 내는)로 테스트한다: 기록 항목, 비용, 턴 중 입력, 권한 모드 판단, 훅 분배, 하네스 도구 호출.
- SDK 실행기는 지금처럼 가짜 `queryFn`으로: SDK 메시지 → `RunnerEvent`(서브에이전트 소속 포함), 구성 옮기기(`disallowedTools`, `allowedTools`, `permissionMode: "default"`), SDK 훅 → 하네스 지점, resume 상태.
- 기록 저장소·옮기기는 임시 폴더와 SDK JSONL 고정 파일로: 옮긴 항목 id가 uuid, 건너뛰기 규칙, 이어 붙이기, 깨진 줄.
- Anthropic 어댑터는 가짜 클라이언트를 주입해 요청 모양과 응답 해석만. 실제 API는 부르지 않는다.
- 기존 인격·기억·관계·성장 테스트는 입력 타입만 바꿔 그대로 통과해야 한다.

## 14. 구현 전 확인 (probe)

구현 계획의 첫 task로 실제 SDK에서 확인한다. 결과는 `docs/suberpowers/notes/probe-results.md`에 남긴다.

1. `disallowedTools`로 `AskUserQuestion`·`ExitPlanMode`·`TodoWrite`(와 이 SDK 버전의 작업 도구)를 끄면 모델이 하네스 도구를 쓰는가. SDK 기본 프롬프트가 꺼진 도구를 계속 부르려 하지 않는가.
2. `permissionMode: "default"`에서 `canUseTool`이 불리는 도구 범위. 읽기 도구는 불리지 않는지, `Bash`·편집은 불리는지.
3. 서브에이전트 실행 중 스트림 이벤트에 `parent_tool_use_id`가 붙어 소속을 가를 수 있는지.
4. Messages API 구조화 출력이 Haiku(`claude-haiku-5-5`)에서 지금 one-shot과 같은 결과를 내는지(기억 기록 프롬프트 하나로).

1이 안 되면 하네스 도구 대신 실행기 내장 도구를 권한 콜백에서 가로채 하네스 처리기로 돌리는 방식(지금 `AskUserQuestion`·`ExitPlanMode` 처리와 같은 방식)으로 SDK 실행기만 맞춘다. 계약과 이벤트는 그대로다.
