# 경계 목록: 지금 코드가 SDK에 묶인 곳

① 루프 경계(`layers.md`)를 만들기 위해 지금 코드에서 Claude Agent SDK에 묶인 곳을 모은다. 2026-12-15 기준.

| # | 곳 | 지금 | 묶인 점 | 경계에서의 자리 |
|---|---|---|---|---|
| 1 | `src/types.ts` `UiEvent` | 화면이 받는 이벤트 | `PermissionMode`를 SDK에서 가져옴, `session_start.apiKeySource`는 SDK 개념, `history`는 터미널용으로 미리 꾸민 줄, `turn_result.costUsd`는 SDK 추정 | 완료(`src/harness/events.ts`) |
| 2 | 이벤트에 없는 것 | — | 생각(thinking), 서브에이전트 소속(`parent_tool_use_id`, probe에서 메인 도구 줄과 섞임 확인), 작업 이벤트(`task_*`), 입력 이미지, 인격 표시(별도 구독) | 완료(`src/harness/events.ts`) |
| 3 | `src/events.ts` | SDK 메시지 → `UiEvent` | 통째로 SDK 형식 | 완료(`src/runner/claudeSdk/events.ts`) |
| 4 | `src/session.ts` | 루프 수명, 입력, 중단, 모델, 권한 모드, 재연결, resume | 공개 API에 `ModelInfo`·`PermissionMode`, resume은 SDK 세션 id, `/compact`는 SDK 명령 문자열로 보냄 | 완료(`src/harness/session.ts`, `src/runner/claudeSdk/runner.ts`) |
| 5 | 권한 | `PermissionRequest`·`Decision`은 대체로 중립 | "항상 허용"을 SDK가 설정 파일에 씀, 계획 승인은 `ExitPlanMode` 도구 이름에 기댐 | 완료(`submit_plan` 하네스 도구, 규칙 판단은 `src/harness/`) |
| 6 | 사용자 질문 | `UserQuestion*`은 중립 | `AskUserQuestion` 도구 이름에 기댐 | 완료(`ask_user` 하네스 도구) |
| 7 | `src/persona/runtime.ts` | 인격 훅 | SDK `HookCallback` 타입, 이벤트 `UserPromptSubmit`·`PostToolUse(Failure)`·`Stop`·`PreCompact`·`SessionEnd`, 결과를 `additionalContext`로 넣음 | 완료(`src/persona/runtime.ts`의 `hookHandlers`, 하네스 훅 지점) |
| 8 | 기억 기록기 | 세션 기록을 읽어 경험을 남김 | `getSessionMessages`로 SDK 기록을 읽음 | 완료(`src/harness/record/`) |
| 9 | `src/persona/oneShot.ts` | 인격 판단·기록·생성용 짧은 호출 | SDK `query()`에 도구를 막고 `structured_output` | 완료(`src/harness/model/`) |
| 10 | 모델 목록 | `/model` | SDK `supportedModels()` | 완료(`src/runner/claudeSdk/runner.ts`가 목록을 알려 줌) |
| 11 | 세션 목록·이전 대화 | `listSessions`·`getSessionMessages` | SDK 기록 | 완료(`src/harness/record/`) |

## 옮긴 결과 (spec 1 구현, 2026-12-15)

- 1·3·4: 화면은 `HarnessSession`(`src/harness/session.ts`)과 `HarnessEvent`(`src/harness/events.ts`)만 본다. SDK 메시지 변환은 `src/runner/claudeSdk/events.ts`로, 루프 수명·재연결은 SDK 실행기(`src/runner/claudeSdk/runner.ts`)로 옮겼다. `src/types.ts`·`src/events.ts`·`src/session.ts`는 지웠다. `/compact`는 `session.compact(지시)`로 부른다.
- 2: 생각, 서브에이전트 소속(`agentId`·`parentAgentId`), 할 일(`todo_update`)이 하네스 이벤트에 들어갔다.
- 5·6: 계획 승인과 사용자 질문은 하네스 도구(`submit_plan`·`ask_user`)이고, SDK 내장 도구는 끈다.
- 7: 인격 런타임은 하네스 훅 처리기(`hookHandlers`)만 낸다. SDK hooks 어댑터는 지웠다.
- 8·11: 기억 기록기, `/resume` 목록, 이전 대화는 하네스 기록(`src/harness/record/`)을 읽는다. 예전 SDK 세션은 시작 때마다 백그라운드로 옮긴다(`migrateSdkSessions`, 이미 옮긴 것은 건너뜀). 새로 옮기는 기록은 임시 파일에 다 쓴 뒤 rename하고, 기억 따라잡기는 옮기기가 끝난 뒤에 한다. 표시 파일(`.migrated.json`)의 캐시(SDK 파일 크기·수정 시각, 하네스 기록별 SDK 세션 id)로 시작 때 바뀐 파일만 읽는다.
- 비용: 실행기가 `turn_end.usageByModel`(SDK `result.modelUsage`의 직전 누적값과의 차이, 서브에이전트·압축 포함)을 내고 하네스가 모델별 가격과 웹 검색 요청 비용으로 턴 비용을 낸다. 차이의 기준은 SDK 실행기 상태(`modelUsage`)에 두어 이어가기 뒤에도 쓴다.
- 도구 결과: `tool_end.summary`는 화면용 한 줄, `tool_end.resultText`는 기록용 결과 글(앞 4,000자, `TOOL_RESULT_MAX_CHARS`)이다.
- 모델: 실행기가 실제 모델을 `model_reported`로 알리고, 하네스는 상태 줄·`/model`용 보고된 모델과 재연결용 요청 모델을 따로 둔다.
- 9: one-shot은 하네스 모델 호출 인터페이스(`src/harness/model/`)로 바로 간다.
- 성장 도구는 SDK MCP 서버 대신 하네스 도구로 실행기에 들어간다.
- SDK import는 `src/runner/claudeSdk/**`에만 있다. SDK 옵션과 `query` 주입은 `src/runner/claudeSdk/factory.ts`가 맡는다(`src/config.ts`는 지웠다).

## 하네스 저장소와 가져오기 (spec 2 구현, 2026-12-16)

- SDK는 Claude Code 설정을 읽지 않는다. `settingSources: []`는 `src/runner/claudeSdk/factory.ts`와 실행기가 항상 준다(probe: 엔진 기본 플러그인은 목록에만 실리고 룰북은 읽지 않음).
- Claude Code 설정(`~/.claude`·프로젝트 `.claude`)을 읽는 곳은 세 군데뿐이다. 가져오기 어댑터(`src/harness/import/`), 예전 SDK 세션 옮기기(`src/harness/record/migrate.ts`), 구성 해석의 프로젝트 `.claude/` 읽기(`src/harness/config/`). 나머지 `src`의 `.claude` 언급은 주석·문구와 `main.ts`가 옮기기에 넘기는 `~/.claude/projects` 경로뿐이다.
- 하네스는 앱 설정 폴더의 `harness/`(룰북·스킬·MCP·훅·권한 규칙)를 구성 해석(`src/harness/config/resolve.ts`)으로 합쳐 실행기에 넘긴다. 권한 규칙 판단(`src/harness/permissionRules/`)과 사용자 훅 실행(`src/harness/userHooks/`)은 하네스가 직접 한다.
- 다른 CLI의 설정은 바뀜을 알리고 가져오기(`/import`)로만 받는다.

