# 경계 목록: 지금 코드가 SDK에 묶인 곳

① 루프 경계(`layers.md`)를 만들기 위해 지금 코드에서 Claude Agent SDK에 묶인 곳을 모은다. 2026-12-15 기준.

| # | 곳 | 지금 | 묶인 점 | 경계에서의 자리 |
|---|---|---|---|---|
| 1 | `src/types.ts` `UiEvent` | 화면이 받는 이벤트 | `PermissionMode`를 SDK에서 가져옴, `session_start.apiKeySource`는 SDK 개념, `history`는 터미널용으로 미리 꾸민 줄, `turn_result.costUsd`는 SDK 추정 | 하네스 이벤트로 다시 정의 |
| 2 | 이벤트에 없는 것 | — | 생각(thinking), 서브에이전트 소속(`parent_tool_use_id`, probe에서 메인 도구 줄과 섞임 확인), 작업 이벤트(`task_*`), 입력 이미지, 인격 표시(별도 구독) | 하네스 이벤트에 넣음 |
| 3 | `src/events.ts` | SDK 메시지 → `UiEvent` | 통째로 SDK 형식 | SDK 실행기 안으로(실행기 어댑터) |
| 4 | `src/session.ts` | 루프 수명, 입력, 중단, 모델, 권한 모드, 재연결, resume | 공개 API에 `ModelInfo`·`PermissionMode`, resume은 SDK 세션 id, `/compact`는 SDK 명령 문자열로 보냄 | 하네스 세션(경계 위) + SDK 실행기(아래)로 나눔 |
| 5 | 권한 | `PermissionRequest`·`Decision`은 대체로 중립 | "항상 허용"을 SDK가 설정 파일에 씀, 계획 승인은 `ExitPlanMode` 도구 이름에 기댐 | 규칙 판단은 하네스, 계획 승인은 하네스 도구(결정됨) |
| 6 | 사용자 질문 | `UserQuestion*`은 중립 | `AskUserQuestion` 도구 이름에 기댐 | 하네스 도구(결정됨) |
| 7 | `src/persona/runtime.ts` | 인격 훅 | SDK `HookCallback` 타입, 이벤트 `UserPromptSubmit`·`PostToolUse(Failure)`·`Stop`·`PreCompact`·`SessionEnd`, 결과를 `additionalContext`로 넣음 | 하네스 훅 지점에 붙음. 지점에 "맥락 더하기"가 필요 |
| 8 | 기억 기록기 | 세션 기록을 읽어 경험을 남김 | `getSessionMessages`로 SDK 기록을 읽음 | 하네스 세션 기록을 읽음(결정됨) |
| 9 | `src/persona/oneShot.ts` | 인격 판단·기록·생성용 짧은 호출 | SDK `query()`에 도구를 막고 `structured_output` | 루프가 필요 없는 호출. 아래 질문 |
| 10 | 모델 목록 | `/model` | SDK `supportedModels()` | 실행기가 알려 주고 하네스가 고름 |
| 11 | 세션 목록·이전 대화 | `listSessions`·`getSessionMessages` | SDK 기록 | 하네스 세션 기록(결정됨) |
