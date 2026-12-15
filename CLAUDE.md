# claud3

Max 요금제로 받은 월 API 크레딧(연결된 Console 조직의 Claude API·Agent SDK 사용분에 적용, Claude Code는 제외)을 쓰기 위한 개인용 터미널 코딩 CLI입니다. Claude Agent SDK(TypeScript) 위에서 Claude Code와 같은 설정(`~/.claude`의 CLAUDE.md, 플러그인, 훅, MCP)으로 동작합니다.

- 설계: `docs/suberpowers/specs/2026-10-21-claud3-design.md` (인격: `docs/suberpowers/specs/2026-11-05-persona-design.md`, 컨디션: `docs/suberpowers/specs/2026-12-14-persona-condition-design.md`, 관계: `docs/suberpowers/specs/2026-12-14-persona-relationship-design.md`, 성장: `docs/suberpowers/specs/2026-12-15-persona-growth-design.md`)
- 0단계 확인 결과: `docs/suberpowers/notes/probe-results.md`
- 구현 계획: `docs/suberpowers/plans/` (다음 작업은 여기서 이어서 진행)

## 구조

| 경로 | 책임 |
|---|---|
| `src/auth.ts` | macOS 키체인 `anthropic-api`에서 API 키 조회 |
| `src/config.ts` | 기본 SDK 옵션 (settingSources, 스트리밍, env의 API 키). 시스템 프롬프트·cwd·모델·권한 모드·훅·하네스 도구는 SDK 실행기가 연결마다 얹는다 |
| `src/asyncQueue.ts` | SDK 실행기가 SDK로 보내는 입력 대기열 |
| `src/harness/events.ts` | 하네스 이벤트 타입(`HarnessEvent`·`RunnerEvent`), 하네스 `PermissionMode`, `TokenUsage`. SDK 타입을 import하지 않는다 (I/O 없음) |
| `src/harness/runner.ts` | `Runner` 계약(`RunnerOpenParams`·`RunnerConfig`·`RunnerCallbacks`·`RunnerSession`)과 상태·입력·권한 요청 타입. `McpServerSpec`은 외부 MCP 서버(stdio·sse·http) 자체 타입, `RunnerCallbacks.hookTimeoutMs?`는 분배기 `timeoutMs`를 실행기 훅 시간 제한으로 잇는다. 하네스가 모드를 바꾸면 `RunnerSession.permissionModeChanged()`를 부른다 (타입만) |
| `src/harness/hooks.ts` | 훅 지점·입력·결과·처리기 타입과 분배기 `createHookDispatcher`(지점마다 처리기를 `add` 순서대로 직렬 호출, `additionalContext`는 빈 줄로 잇고 `block`은 첫 값을 남김, 처리기 예외는 지점별 한 번 경고하고 나머지는 계속, `timeoutMs`는 지점 최댓값) |
| `src/harness/prompts.ts` | 사용자에게 묻는 권한·질문 계약 타입(`PermissionRequest`·`PermissionDecision`·`PermissionPrompter`, `UserQuestion*`). SDK를 import하지 않는다 (타입만) |
| `src/harness/permissions.ts` | `createPermissionGate`: 모드별 도구 권한 판단(plan은 편집·Bash 거절, acceptEdits는 편집 자동 허용, 그 밖은 prompter로 묻고 "항상 허용"은 도구+요약 키로 게이트 수명 동안 기억), 거절·계획 모드 문구 상수 |
| `src/harness/pricing.ts` | 모델별 가격표와 `estimateCostUsd`(같은 키 → 가장 긴 접두어 → Opus 5.5 가격) (I/O 없음) |
| `src/harness/model/client.ts` | 모델 호출 인터페이스 `ModelClient.structured`(`StructuredRequest`·`StructuredResult`)와 실패 `ModelCallError`(`reason`: API `stop_reason`·`invalid_json`·`no_text`, 비용 포함). SDK를 import하지 않는다 |
| `src/harness/model/anthropic.ts` | `createAnthropicModelClient`: Messages API `output_config` json_schema 호출(`createMessage` 주입, 기본은 `@anthropic-ai/sdk` 클라이언트 한 번 생성), 요청 전에 schema 복사본에서 API가 거부하는 키워드(`maxItems`·숫자·문자열 제약, `minItems` 2 이상)를 재귀로 뺀다(`stripUnsupportedSchemaKeywords`), object에 `additionalProperties`가 없으면 false로 채움(원본 불변), 응답 글 JSON·네 칸 토큰·`estimateCostUsd` 비용, `refusal`·`max_tokens`·JSON 아님·text 없음은 `ModelCallError`, 클라이언트 오류는 그대로 던짐 |
| `src/harness/record/types.ts` | 세션 기록 항목 타입(`RecordHeader`·`RecordEntry`, spec 8절. 내용 항목은 선택 `aliases`(옮긴 기록에서 항목이 없는 SDK 줄의 uuid)를 가질 수 있음), `parseRecordLine`(`unknown`에서 좁혀 검증, 깨진 줄은 undefined), `projectKey`(영숫자가 아닌 글자를 `-`로). `runner.state`·`runner_state.state`는 `unknown`으로 둔다 (I/O 없음) |
| `src/harness/record/store.ts` | `createRecordStore`: `<configDir>/sessions/<프로젝트 키>/<세션 id>.jsonl` 쓰기(`create`의 `RecordWriter.append`는 동기 호출·내부 직렬화·실패는 writer당 경고 한 번, 이어가기는 머리를 다시 쓰지 않는 `reopen`)·`open`·`list`(최신순, 제목은 `title` → 첫 user 앞 50자, 머리가 깨진 파일은 뺌)·`findBySdkSessionId`(모든 프로젝트 훑기, 머리와 모든 `runner_state`). 깨진 줄은 건너뛰고 파일당 한 번 경고 |
| `src/harness/record/migrate.ts` | `migrateSdkSessions`: 앱이 SDK로 만든 예전 세션(`<claudeProjectsDir>/<프로젝트>/<세션 id>.jsonl` 중 처음 entrypoint가 `sdk-ts`인 파일, 하위 폴더는 보지 않음)을 하네스 기록으로 옮긴다(spec 9절). SDK 파일은 읽기만 하고 SDK 타입을 import하지 않는다. `<configDir>/sessions/.migrate.lock` 잠금(`fileLock.ts`, 못 얻으면 경고하고 이번엔 옮기지 않음, 세션마다 `refresh`) 안에서 돈다. 머리 `runner: { id: "claude-sdk", state: { sdkSessionId } }`·`migratedFrom`·메시지의 `cwd`·첫 시각·`findPersona` 인격. 항목 id = SDK uuid(한 줄이 여러 항목이면 uuid는 마지막 항목, 앞은 `<uuid>:<순번>` — 기억 커서 경계 유지), user(메타·압축 요약·`isVisibleInTranscriptOnly`·origin이 human이 아니면 `injected`), queued_command 첨부는 옛 `getSessionMessages`처럼 전달된 것만 user(absorbed_mid_turn 기록의 횟수만큼 같은 키(`delivery_id` → `source_uuid`)의 마지막 사본, 아니면 뒤따르는 첫 줄이 응답이거나 뒤에 메시지가 없으면 전달; id = `source_uuid`, 줄 uuid는 `aliases`), assistant(text 블록은 빈 줄로 이음)·tool_call·tool_result(앞 4,000자, Agent·Task 도구와 그 결과는 뺌), compact(`compact_boundary`), 서브에이전트(`isSidechain`)는 `agentId`(없으면 `sidechain`)를 붙이고 지시 글은 뺌, title(custom → ai → summary의 첫 줄). 항목이 생기지 않는 본 대화 user·assistant 줄의 uuid는 직전(없으면 다음) 항목의 `aliases`. 중간의 깨진 줄은 건너뛰고 파일당 경고 한 번, 끝 줄이 깨졌으면 쓰는 중으로 보고 그 앞까지. `<configDir>/sessions/.migrated.json`(`{ files: { [id]: { lastUuid, lastEntryId? } } }`, 임시 파일 → rename)에 성공한 세션만 적고, 적힌 세션은 `lastUuid` 다음 줄부터 `reopen`으로 이어 붙인다(uuid를 못 찾으면 실패, 기록의 마지막 항목이 `lastEntryId`와 다르거나 `runner_state`가 있으면 하네스가 주인이라 건너뜀, 기록 파일이 없어졌으면 새로 옮김). 표시 없이 `findBySdkSessionId`에 있으면 건너뜀. 쓰기 실패(다시 열어 확인)는 그 파일만 실패로 경고 |
| `src/permissionModes.ts` | 권한 모드 목록·순환·파싱과 설명 문구 |
| `src/harness/session.ts` | `HarnessSession`: 화면이 보는 세션(`onEvent`·`start(resume?)`·`send`·`interrupt`·`setModel`·`listModels`·`setPermissionMode`·`compact`·`replace(resume?)`·`close`, `sessionId`·`currentPermissionMode`·`currentModel`·`totalCostUsd`·`isBusy`). `Runner`만 알고 SDK·persona를 import하지 않는다. 연결마다 하네스 도구 세 개(`ask_user`·`submit_plan`·`update_todos`) + `extraTools()`, 세 내장 도구 끄기(`askUser`가 없으면 `ask_user`는 "이 화면에서는 질문에 답할 수 없습니다"). 훅 분배기에 계획 모드 처리기(UserPromptSubmit 맥락 `PLAN_MODE_CONTEXT`, PreToolUse에서 편집·Bash 막기)를 맨 앞에, 그 뒤 `hookHandlers`를 생성자에서 등록(`hookTimeoutMs`로 이음). 턴 중·연결 전(시작 전·교체 중) 입력 보관(isError `turn_end`도 턴을 닫고, `disconnected`면 보관 입력을 버리고 "재연결로 대기 중 입력이 취소되었습니다" error), `turn_end`의 usage·model로 `estimateCostUsd` → `turn_result`·누적(`initialTotalUsd`에서, 교체하면 0). 기록은 첫 항목 때 만들고(입력 없는 세션은 파일 없음, 그 전에 온 `runner_state`는 들고 있다가 머리 다음에 씀) 글은 소속별로 모아 그 소속의 도구 시작·`agent_end`, 부른 쪽의 `agent_start`, `turn_end`, 닫기·교체 전에 assistant 항목 하나로, 도구 결과는 앞 4,000자, 첫 입력이면 `title`, `runner_state`는 `state().value`. 쓰기 예외·리스너 예외는 각각 경고 한 번 뒤 계속. `compact`가 던지면 busy를 되돌린다. `replace(id)`는 같은 실행기·상태가 있는 기록만(`history` 이벤트 뒤 `resume`으로 열고 같은 파일에 `reopen`), 아니면 error를 내고 지금 세션을 둔다. 실행기가 이벤트를 끝내면 세션을 닫는다 |
| `src/harness/guards.ts` | `unknown` 좁히기 도우미 `isRecord`(하네스는 persona를 import하지 않으므로 `src/persona/guards.ts`와 같은 동작을 따로 둠) |
| `src/harness/fileLock.ts` | `withFileLock`: `<파일>.lock` 디렉터리 잠금(기본 최대 3초 대기 `waitMs`, 10초 넘은 잠금은 치움). 잠금 안 `owner` 파일에 토큰을 적어 해제는 자기 잠금일 때만 하고, task가 받는 `HeldLock.refresh()`로 mtime을 갱신해 오래 걸리는 작업의 잠금이 낡은 것으로 치워지지 않게 한다. 인격의 기억·관계·성장 파일 저장과 세션 옮기기가 함께 쓴다 |
| `src/harness/tools.ts` | 하네스 도구 정의(실행기 무관, SDK import 없음): `HarnessTool`·`HarnessToolResult`와 `ask_user`(질문, `parseUserQuestions` 검증)·`submit_plan`(계획 승인 질문 → 모드 전환)·`update_todos`·`submit_research`. `inputSchema`는 손으로 쓴 JSON Schema이고 처리기는 `unknown` 입력을 직접 좁힌다 |
| `src/harness/toolSummary.ts` | 도구 입력 한 줄 요약 `summarizeToolInput`(Bash는 명령 첫 줄, Read·Edit·Write는 경로, Grep·Glob은 패턴, 질문 도구는 질문 수·첫 질문, 그 밖은 JSON, 80자). SDK 실행기와 이전 대화 그리기가 함께 쓴다 (I/O 없음) |
| `src/runner/claudeSdk/events.ts` | SDK 메시지 → `RunnerEvent` (I/O 없음, 연결마다 새 매퍼). 최상위 글·생각은 stream_event에서만, `parent_tool_use_id`가 있는 assistant의 글·생각·도구와 user의 도구 결과는 `agentId`를 붙여 낸다. `Agent`(·`Task`) 도구는 `tool_start`·`tool_end` 대신 `agent_start`(서브에이전트가 불렀으면 `parentAgentId`)·`agent_end`. `compact_boundary` → `compact_done`(trigger·전후 토큰). 모르는 메시지는 빈 배열. `token_usage`는 입력·캐시 읽기·캐시 쓰기·출력을 나눔(받는 중이면 글자 수로 추정). `result` → `turn_end`(비용 없이 result의 usage, 없으면 센 값, 모델은 init). `agentOf(toolUseId)`로 서브에이전트 도구의 소속(도구 결과가 오면 지움). 하네스 도구 이름은 접두어를 뗀다 |
| `src/runner/claudeSdk/tools.ts` | 하네스 도구 → in-process MCP 서버 `harness`(`createHarnessMcpServer`, 연결마다 새 인스턴스). `tools: []`로 만든 서버의 저수준 MCP `Server`에 `tools/list`·`tools/call`을 직접 등록해 JSON Schema를 변환 없이 쓴다. 처리기 예외는 `isError`와 사유. 이름 도우미 `sdkToolName`(`mcp__harness__` 붙임)·`displayToolName`(하네스 도구만 뗌) |
| `src/runner/claudeSdk/hooks.ts` | 9개 훅 지점을 SDK hooks로(`createSdkHooks`). SDK 입력 → 하네스 `HookInput`(세션 id는 하네스 것, 도구 이름 접두어 뗌, `fork`는 `startup`, 도구 결과는 글 아니면 JSON, 사용자 중단(`is_interrupt`)으로 끝난 `PostToolUseFailure`는 하네스에 묻지 않음), `block` → `decision: "block"`·`reason`(PreToolUse는 `permissionDecision: "deny"`도), `additionalContext` → 맥락을 받는 지점의 `hookSpecificOutput`. 시간 제한은 `hookTimeoutMs`를 초로 올림. `callbacks.hook` 예외는 빈 출력 |
| `src/runner/claudeSdk/runner.ts` | `createClaudeSdkRunner({ queryFn, baseOptions })`(`id: "claude-sdk"`, 상태 `{ sdkSessionId }`). 연결마다 옵션 구성(SDK 모드는 하네스 `auto`일 때만 `auto`, 나머지 `default`, `disallowedTools`에 `AskUserQuestion`·`ExitPlanMode`·`TodoWrite`와 `disabledBuiltinTools`, 하네스 도구는 `allowedTools`, `systemAppend`, `loadExternalSettings: false`면 `settingSources: []`, `builtinTools`면 `tools`, baseOptions 훅 뒤에 하네스 훅). 모드 반영은 `permissionModeChanged()` 때 바로, `send`·`compact` 직전에 한 번 더(안전망). 모드 변경과 입력 전달은 대기 사슬로 순서를 지킨다. auto 진입 실패는 error만 내고 입력을 보내고, auto 이탈 실패는 입력을 보내지 않고 error와 isError `turn_end`(턴 중 변경이면 진행 중 턴을 interrupt). UserPromptSubmit `source`는 SDK `source`가 기계 입력이면 injected, 아니면 보낸 글과 같을 때 그 source. 매퍼 예외는 `error`만 내고 연결을 유지. init의 session_id가 바뀌면 `runner_state`. `compact`는 `/compact [지시]` 입력. 끊기면 `error`(턴 중이면 isError `turn_end`도, 이때만 `disconnected: true`) 뒤 SDK 세션 id로 한 번 재연결, 다시 끊기거나 id가 없으면 이벤트를 끝낸다. `canUseTool`은 `callbacks.canUseTool`로(서브에이전트 도구면 `agentId`) |
| `src/userQuestions.ts` | 질문 입력 검증(`parseUserQuestions`, 하네스 `ask_user`가 씀), 답(번호·직접 입력) 해석, 질문·답 요약 문구. 타입은 `src/harness/prompts.ts`에서 가져온다 |
| `src/sessionList.ts` | 하네스 기록(`RecordStore.list`)에서 프로젝트 세션 목록(최신순, 제목·마지막 대화 시간, 지금 세션 제외) 읽기와 시간 문구 |
| `src/sessionHistory.ts` | 하네스 기록 항목 → 화면 줄(마지막 100줄) 변환 `historyLines(entries)`(`agentId` 있는 항목·`source: "injected"` 입력·compact는 뺌, 거르기는 `isVisibleEntry`, 도구 줄은 `summarizeToolInput`). 사용자 글 거르기 `userText`(빈 글·슬래시 명령 기록 제외)는 기억 구간 만들기와 함께 쓴다 |
| `src/usageStore.ts` | `~/.config/claud3/usage.json`(`CLAUD3_CONFIG_DIR`로 변경)의 누적 비용·시작 잔액 읽기/쓰기 |
| `src/workspaceInfo.ts` | 상태 줄의 현재 디렉터리(`~` 축약)와 git 브랜치 읽기 |
| `src/userConfig.ts` | `~/.config/claud3/config.json`의 claud3 전용 설정(기본 권한 모드, 개인 휴가 `holidays`) 읽기와 우선순위. 날짜 형식이 아닌 `holidays` 값은 그 값만 경고(객체·배열은 JSON으로 표시)하고 버리고, 중복은 한 번만, 남는 날짜가 없으면 키를 넣지 않는다 |
| `src/commands.ts` | 슬래시 명령(`/cost`·`/model`·`/mode`·`/clear`·`/compact`·`/resume`·`/help`·`/persona-create`·`/condition`·`/condition-create`·`/relationship`·`/growth`) 파싱·실행과 `HELP_TEXT`. `/compact [지시]`는 `session.compact(지시)`를 부른다(턴 중이면 바쁨 문구, 실패는 문구로). `/resume`은 하네스 기록 목록을 읽고, 예전 SDK 세션 옮기기가 진행 중이면 "이전 대화를 옮기는 중이에요" 줄을 함께 낸다. 인자 없는 `/resume`은 화면의 `pickSession`으로 고른다. `/persona-create`는 화면의 `askQuestions`·`commandSignal`과 main의 `createPersona`를 쓴다. `/condition`은 런타임의 `conditionReport()`를 출력하고, `/condition-create [이름]`은 main의 컨디션 시트 만들기를 쓴다. `/relationship`은 관계 수치 문구를 출력하고, `/relationship review`(대기 제안 승인·다시 쓰기·나중에)·`/relationship recompute`(처음부터 다시 계산)는 `askQuestions`·`commandSignal`로 묻는다. `/growth`는 성장 기록(`growth.report()`)을 출력한다. 숨은 하위 명령은 spec 4.6 |
| `src/diffView.ts` | Edit·Write 도구 입력을 diff 문자열(파스텔 배경 + 진한 글자, 줄 전체 폭)과 아래 요약(경로, 행·줄 수 삭제·추가)으로 변환 |
| `src/markdown.ts` | 스트리밍 텍스트를 줄 단위로 마크다운 스타일링 |
| `src/inputHistory.ts` | 입력 기록 파일 읽기/저장 (화면 공용, 한 줄에 JSON 문자열 하나라 여러 줄 입력도 저장, 예전 형식 줄도 읽음) |
| `src/persona/tuning.ts` | 인격 수치 상수(변화량·배율·반감기·경계값)와 칭찬·욕·테스트 명령·행동 줄 패턴 |
| `src/persona/guards.ts` | `unknown` 좁히기 도우미(`isRecord`) |
| `src/persona/text.ts` | 코드 포인트 단위 자르기·글자 수(`sliceChars`·`charCount`), 부호 붙인 정수 문구(`signed`) |
| `src/persona/profile.ts` | `PersonaProfile`·`PersonaDraft` 타입, 인격 파일 검증(`unknown`에서 좁힘), 초안 필드 걸러내기 |
| `src/persona/mood.ts` | 기분 상태 머신 (I/O 없음): 이벤트 적용(민감도·증가분 배율·반복 체감·커플링·업무 시간 상한, 기억 회상 `recall`), 감쇠(기준점 `MoodBaseline`을 향함, 기본 0), 방향·세기, 부호 전환. 반복 체감은 `DAMPED_EVENT_KINDS`만 `repeatFactor`로 줄인다 |
| `src/persona/turnEvents.ts` | 입력 반복(bigram 유사도), 칭찬·욕 키워드 후보(`toneCandidates`, 이벤트는 대상 판단기가 정함), 도구 성공·실패·테스트 통과(하네스 `HookInput` 기준), 느린 턴 → 이벤트 (I/O 없음). 하네스가 넣은 입력인지는 훅 입력의 `source`로 판단한다(실행기가 정함) |
| `src/persona/signals.ts` | 시각·요일·업무 시간·쉰 시간, 메모리 여유율(darwin은 `sysctl kern.memorystatus_level`)·CPU 사용률(darwin은 `os.cpus()` 200ms 간격 두 번 읽기, 주입 `readCpuUsage`, 그 밖은 loadavg) → 이벤트 |
| `src/persona/actions.ts` | 행동 줄 `(…)` 추출(코드 블록 제외), 반응 찾기(인격 반응 → 기억 → Haiku 판단(`ModelClient`, 출력 512토큰), 10초 시간 제한), 대상 판단기(`resolveTone`·`createToneJudge`: 키워드 후보가 있을 때만 Haiku가 인격을 향한 말인지 `persona`·`other`·`not_said`로 판단, `persona`만 praise·insult, 실패·시간 초과면 미반영) |
| `src/persona/prompt.ts` | 시스템 append(인격 소개·규칙, 시작 기억 `## 기억`)와 턴별 `[이름 상태]` 문구(떠오른 기억 포함, 첫 줄 방향 뒤에 컨디션 `notable` 문구). 시스템 append는 인격 소개 단락 뒤에 확정된 관계 서술을 `## 지금의 관계`로 넣고, 0단계이거나 확정 서술이 없으면 넣지 않는다. 그 뒤에 대기 초안·원본 충돌이 있을 때만 `## 마음에 담아 둔 변화`(꺼낼지는 인격이 정함, `propose_profile_change`·`withdraw_profile_change` 안내)를 넣고, 없으면 append가 그대로다 (I/O 없음) |
| `src/persona/store.ts` | `<configDir>/personas/`의 인격·기분 파일 읽기/쓰기, 깨진 기분 파일은 `.broken`으로. 인격 목록에서 `.mood.json`·`.memories.json`·`.condition-sheet.json`·`.condition-state.json`·`.relationship.json`·`.relationship-rules.json`·`.growth.json`·`.current.json`·`.growth-rules.json`은 뺀다 |
| `src/persona/memory/experience.ts` | 기억 타입·검증, 합치기·개수 정리, 시작 기억 선택, 턴별 회상(bigram), 회상 이벤트, 구간 기분 요약. 경험에 선택적 `relationship`(친밀도·신뢰 원래 값) (I/O 없음) |
| `src/persona/memory/segment.ts` | 하네스 기록 항목 + 커서(항목 id) → 기록할 대화 구간(도구는 이름·성패만, 길이 제한, 앞 구간 맥락, `agentId`·injected 입력 제외, 커서는 항목 id나 `aliases`로 찾고, 기록에 없으면 마지막 compact 항목 다음부터, compact가 없으면 처음부터) (I/O 없음) |
| `src/persona/memory/recordPrompt.ts` | 기억 기록 Haiku 프롬프트(선정 기준·중요도), JSON schema, 출력 해석. 경험마다 친밀도·신뢰(−3~3 정수, 빠지거나 범위 밖이면 그 축 0) (I/O 없음) |
| `src/persona/memory/memoryStore.ts` | `<이름>.memories.json` 읽기·저장. 저장은 `<파일>.lock` 디렉터리 잠금(최대 3초 대기, 10초 넘은 잠금은 치움, 잠금 코드는 `src/harness/fileLock.ts`) 안에서 디스크와 합치고 오래된 세션을 정리해 쓴다. 깨진 파일은 `.broken`으로. `findPersonaBySession`은 `*.memories.json`(이름순, 깨지거나 읽지 못한 파일은 건너뜀)에서 SDK 세션 id가 등록된 인격 이름을 찾는다(세션 옮기기의 `findPersona`) |
| `src/persona/memory/recorder.ts` | 세션 등록·커서(기록 항목 id), 기록 항목은 `readEntries`로 읽음, 기록 대기열(한 번에 하나, 같은 세션 합치기, `urgent` 요청은 맨 앞), 기록 전 디스크 커서 반영, 구간 기준 경험 id, Haiku 호출(`createRecordModel(modelClient)`, 출력 2048토큰, 60초 시간 제한), 실패 3회 포기, 따라잡기. 경고는 한 번, 기억 내용은 화면에 내지 않는다. 기억 저장이 성공하면 새 경험만 `onRecorded`로 넘긴다(관계 원장용) |
| `src/persona/relationship/rules.ts` | `RelationshipRules`와 기본값(동결), 규칙 파일 항목별 검증(범위 밖 항목만 경고하고 아래 단계 값 사용)·부분 병합(객체는 깊이, 배열은 통째 교체), 지문, 직선 사상 `linear`, 규칙 변경 문구 (I/O 없음) |
| `src/persona/relationship/ledger.ts` | 관계 파일 타입·엄격한 검증(원장 위치 표시가 맞아야 함), 원장 합치기(경험 id·날짜 중복 없이 뒤에 붙임), 이력 (I/O 없음) |
| `src/persona/relationship/compute.ts` | 스냅샷에 새 항목을 날짜 오름차순(같은 날은 함께한 날 먼저, 같은 종류는 원장 순서)으로 증분 반영, 하루 상한(양수만), 단계 오름·하향 여유, 규칙 변경 기록(지금 단계에서 시작해 새 규칙(하향 여유 포함)으로 단계를 다시 정함, 수치는 그대로), 처음부터 다시 계산, 민감도 배율 (I/O 없음) |
| `src/persona/relationship/proposal.ts` | 단계 서술 Haiku 프롬프트·schema·출력 해석(signal abort와 묶음), `createStageProposalModel(modelClient, onCost)`(출력 2048토큰), 근거 기억 고르기, 제안 생성, 확정(`withApproved`). 제안 필요 판단은 스냅샷 단계 이하 가장 높은 확정 기준이고, 현재 단계보다 높은 대기는 낡은 것(`hasFreshPending` 거짓)으로 보고 현재 단계 제안으로 바꾼다 |
| `src/persona/relationship/report.ts` | `/relationship` 출력 문구(수치는 내림, 다음 단계까지 남은 양은 올림), 다시 계산 미리보기, 관계 꺼짐 문구 (I/O 없음) |
| `src/persona/relationship/store.ts` | `<이름>.relationship.json` 읽기·저장(잠금 안에서 디스크와 합침, 시작 때 깨진 파일은 `.broken`)과 규칙 파일 읽기 |
| `src/persona/relationship/tracker.ts` | 관계 추적기: 원장 추가·스냅샷 갱신·저장 재시도, 백그라운드 제안 생성(실패 횟수·포기, 생성 중 단계가 내려가면 대기를 넣지 않음), approve·rewrite(디스크 대기 단계가 같을 때만 바꾼다. 결과 종류 `noPending`·`changed`·`aborted`·`failed`, signal이 abort되면 대기를 바꾸지 않음), recompute |
| `src/persona/relationship/review.ts` | `/relationship review`(승인·다시 쓰기·나중에)·`recompute` 흐름. 다시 쓰기 결과 종류별 문구, 다시 쓰는 중 중단되면 대기를 그대로 두었다고 알린다(다시 쓴 뒤 중단되면 새 제안을 대기로 두었다고). 낡은 높은 단계 대기를 승인하면 `<N>단계에 오르면 반영돼요`. `hasPendingProposal`은 현재 단계 이하 대기만. 예외는 문구로 출력 |
| `src/persona/growth/changes.ts` | 성장 연산(`set`·`add`·`remove`)과 바꿀 수 있는 경로 허용 목록(문자열 일치로만 판단, 프로토타입 키 거부), 경로 값 읽기, 인격이 낸 입력 검증(글자 수 제한, 시스템이 `before`·`base` 채움), 적용, 항목 같음(키 순서 무시), 사람이 읽는 문장 (I/O 없음) |
| `src/persona/growth/rules.ts` | `GrowthRules`(`minWeight`·`minDays`·`maxOps`)와 기본값(동결), 규칙 파일 항목별 검증·부분 병합(범위 밖 항목만 경고하고 아래 단계 값 사용) (I/O 없음) |
| `src/persona/growth/ledger.ts` | 성장 파일 타입(`changes`·`draft`·`history`·`projection` 등)·엄격한 검증, 묶음 id로 합치기, 승인·거절·철회·결정 없음 기록 함수와 숨은 하위 명령(spec 4.6)용 기록 함수 (I/O 없음) |
| `src/persona/growth/project.ts` | 원본 + 유효한 묶음 → current 프로필(승인 순 적용), 충돌(마지막 `set`의 `base`가 원본 값과 다름, 성장분을 씀), 원본 지문, 투사 결과 검증 (I/O 없음) |
| `src/persona/growth/draft.ts` | 초안 조건(`shouldDraft`: 대기 초안 없음·새 기억 중요도 합·마지막 결정 뒤 일수·쉬는 중 아님), Haiku 프롬프트(바꿀 것 없음이 기본, 관계 단계 서술·최근 이력 포함)·schema·`createGrowthDraftModel(modelClient, onCost)`·해석(어긋난 연산·`maxOps` 초과분·모르는 근거 id만 버림) |
| `src/persona/growth/tracker.ts` | 성장 추적기: 모든 저장을 직렬화 큐 하나로(잠금 안에서 디스크와 합침, 저장 실패는 메모리를 바꾸지 않고 이유를 돌려줌), 시작 때 current 쓰기·대기 초안 재검증·초안 확인(`start()`는 관계를 연 뒤 부름), 백그라운드 초안 생성(실패 3회 연속이면 쉼, 만드는 중 결정이 있으면 결과를 버림), `approve`·`decline`·`withdraw`와 숨은 하위 명령(spec 4.6)용 처리·디스크 기준 묶음 조회(`readChange`), current 쓰기는 store의 `syncCurrentProfile`로 잠금 안에서 디스크 revision의 투사를 쓴다(늦은 창이 낡은 투사로 덮지 않음), 세션 프로필·충돌(시작 때 고정) |
| `src/persona/growth/store.ts` | `<이름>.growth.json`·`<이름>.current.json`(원자적 쓰기)·규칙 파일(전역 `<configDir>/growth-rules.json` → 인격별 `<이름>.growth-rules.json`) 읽기·쓰기. `syncCurrentProfile`은 growth 잠금 안에서 디스크를 읽어 투사를 정하고 current와 `projection` 메타를 함께 쓴다. 깨진 성장 파일은 옮기지 않고 그 자리에 둔다 |
| `src/persona/growth/context.ts` | 대기 초안·충돌·기억 → 시스템 append의 `## 마음에 담아 둔 변화`에 넣을 문구(메모·바뀔 것·근거·충돌). 둘 다 없으면 null (I/O 없음) |
| `src/persona/growth/tools.ts` | 성장 하네스 도구 두 개(`createGrowthHarnessTools`, 실행기 무관 `HarnessTool`, 입력은 직접 좁혀 틀리면 `isError`): `propose_profile_change`(연산 검증 → 질문 창 `승인`/`거절`/직접 입력 → 승인만 `approve`, 근거는 모르는 id·중복 제거 뒤 `GROWTH_EVIDENCE_MAX`개이고 비면 대기 초안의 근거, 질문 창 예외는 `사용자가 답하지 않았어요.`, 답을 받은 뒤 abort면 승인이어도 반영하지 않음, 설명에 허용 경로)·`withdraw_profile_change`. `createGrowthTools`의 `harnessTools()`는 부를 때마다(연결마다) 같은 도구(같은 질문 창·직접 쓴 글 상태 한 벌)를 돌려준다. 질문 창은 `bindAsker`로 늦게 묶음(TTY가 아니면 승인을 받을 수 없다고 답함). 도구 이름·설명에 숨은 하위 명령을 쓰지 않는다 |
| `src/persona/growth/report.ts` | `/growth` 출력(날짜·메시지 앞부분·변경 요약·원본과 다른 곳, 대기 초안은 보이지 않음)과 꺼짐 문구 (I/O 없음) |
| `src/persona/growth/commands.ts` | `PersonaGrowth`(`report`와 숨은 하위 명령(spec 4.6): 묶음은 `readChange`로 디스크에서 찾음)와 성장 파일을 읽지 못했을 때의 꺼진 명령 |
| `src/persona/runtime.ts` | 하네스 `hookHandlers`(`UserPromptSubmit`·`PostToolUse(Failure)`·`Stop`, 기억이 있으면 `PreCompact`·`SessionEnd`, SDK를 import하지 않음)로 기분 갱신·저장·주입. `HookInput`의 `source`가 `human`일 때만 수치에 반영, `PreCompact`·`SessionEnd`의 `timeoutMs`는 대기 20초+여유 5초. 사용자 입력에서 대상 판단과 행동 반응 판단을 동시에(`Promise.all`) 돌려 반복 → 대상 판단 → 행동 반응 순서로 적용, 직렬화, 예외 격리, 구독. 컨디션: 입력·도구 훅·`Stop` 등 기분을 갱신하는 모든 훅에서 하루 굴림(`rollDay`)·컨디션 계산(기준점·배율은 감쇠·이벤트에 반영), 종류별 반복 창(30분, 메모리에만 둠), 하루 요약(업무 시간 밖 턴·최대 stress), 바뀐 상태 저장(실패해도 턴은 계속), `setConditionSheet`(직렬화 안에서 교체·초기 상태 저장)·`conditionReport`(`/condition`용, 직렬화 안에서 하루 굴림·바뀐 상태 저장, 계산 실패면 실패 문구). 계산·저장 경고는 런타임당 한 번. 기억: 세션 등록, 10턴·압축 직전(최대 20초 대기)·`/clear`에 기록 요청(기분 대기열 밖), 회상, 기분 표시점. 관계: 칭찬·욕·반복 입력·사용자 행동 이벤트에만 신뢰·친밀도 민감도 배율을 곱해(컨디션 배율과 곱한 뒤 범위로 자름) 적용, 그날 첫 사용자 입력(기계 입력 제외)에 함께한 날 기록(실패는 경고만), 스냅샷 갱신 구독. 성장: 받은 `growth` 맥락을 시스템 append에만 넘긴다 |
| `src/persona/bootstrap.ts` | `--persona` 이름으로 인격·기분·기억을 읽어 기록기(기본 `readEntries`는 `RecordStore.open`)와 런타임 생성, 시작 따라잡기(백그라운드), 실패 문구. `modelClient`(`ModelClient`)를 받아 판단기·기록 모델·단계 서술 모델·성장 초안 모델에 넘긴다(`queryFn`·`env`는 받지 않음). 기억 파일을 읽지 못하면 경고 후 기억 없이 연다. 컨디션 시트·상태도 읽어 런타임에 넘기고(`extraHolidays`·`random` 주입), 읽지 못하면 경고 후 컨디션 없이 열고, 이유를 `disabledReason`으로 넘긴다(런타임은 그동안 상태를 저장하지 않고 `/condition`이 이유를 알린다. `setConditionSheet`로 새 시트가 들어오면 저장을 켠다). 관계: 규칙 파일(전역 → 인격별)과 관계 파일을 읽어 추적기를 만들고 규칙이 바뀌었으면 `rulesChanged`를 기록(시작 때 한 번)하며, 기록기의 `onRecorded`를 추적기에 잇고, 시작 때 단계 서술 제안을 확인하고(백그라운드), 읽지 못하면 경고 후 관계 없이 열며 `/relationship`이 이유를 알린다. 결과에 `relationship`(`PersonaRelationship`: 보고·review·recompute·`hasPendingProposal`)을 담는다. 성장: 원본을 읽은 뒤 규칙(전역 → 인격별)·성장 파일을 읽어 추적기를 만들고(읽기만 감싸 예외 처리, 규칙·성장 파일을 읽지 못하거나 성장 파일이 깨졌으면 경고 후 원본으로 시작하고 `/growth`가 이유를 알림) 투사된 프로필(`<이름>.current.json`)을 기억·관계·런타임에 넘긴다. 성장 → 관계 순으로 열고(세션 프로필은 추적기 생성 때 정해짐), 성장 추적기 `start()`는 관계를 연 뒤 불러 초안이 관계 추적기의 현재 확정 단계 서술을 매번 읽게 한다. 기록기의 `onRecorded`는 관계·성장 추적기 둘 다에 잇는다. 대기 초안·충돌을 `GrowthPromptContext`로 만들어 런타임에 넘기고, 결과에 `growth`(`PersonaGrowth`)와 `growthTools`(성장이 켜졌을 때만)를 담는다 |
| `src/persona/validateFile.ts` | `--validate-persona`: 인격 파일 검사(`validateProfile` + 파일 이름과 `name` 일치, `<이름>.current.json`도 `<이름>`과 일치로 봄), 종료 코드 0·1·2와 stderr 줄 (API 키·SDK·네트워크 없음) |
| `src/persona/create.ts` | `/persona-create` 흐름: 참고 자료 → 조사(`Runner` 세션: 내장 도구 WebSearch·WebFetch와 `submit_research`만, 설정 격리, 도구 호출 15번·추정 $0.5 넘으면 `interrupt`) → 설문 → 생성(`ModelClient`, Opus, 성향·반응을 두 번 나눠 묻고 호출마다 출력 4096토큰, 반응 수치는 ±40 정수로 맞춤) → 확인·저장 |
| `src/persona/condition/dates.ts` | 로컬 날짜 키(`YYYY-MM-DD`) 검사·생성, 날짜 더하기·차이(UTC 기준이라 서머타임 무관) |
| `src/persona/condition/sheet.ts` | 컨디션 시트 타입(효과: 기준점·증가분 배율, 하루 리듬·요일·계절·연휴·주기·드문 사건)과 `unknown` 검증, 범위 제한 |
| `src/persona/condition/holidays.ts` | 내장 공휴일 표(2026~2030)와 연휴 묶음 전개, 어제·오늘·내일의 eve·day·after 판정, 개인 휴가 반영 |
| `src/persona/condition/state.ts` | 컨디션 상태(`rolledOn`·진행 중인 드문 사건·하루 요약) 타입·검증, 하루 굴림 `rollDay`(무리 점수로 사건 확률 상승, 쿨다운), 하루 요약 기록 (I/O 없음, 난수 주입) |
| `src/persona/condition/compute.ts` | 시트·상태·시각·휴가 → 오늘의 기준점·배율·`notable`·출처 계산. 시트가 없으면 요일 stress 배율만 (I/O 없음) |
| `src/persona/condition/report.ts` | `/condition` 출력 문구(사건 진행·기준점·배율·반영 출처·무리한 날 수), 시트·인격 없음 문구, 계산 실패 문구(`conditionFailedMessage`), 시작 때 파일을 읽지 못해 꺼진 경우 문구(`conditionDisabledMessage`) |
| `src/persona/condition/store.ts` | `<이름>.condition-sheet.json`·`.condition-state.json` 읽기·저장. 시트가 깨졌으면 파일은 두고 경고, 상태가 깨졌으면 `.broken`으로 |
| `src/persona/condition/create.ts` | `/condition-create` 흐름: 인격 읽기 → Haiku 시트 초안(`ModelClient`, 두 부분 schema를 차례로 묻고 합침, 부분마다 출력 4096토큰·60초 시간 제한, 검증 실패 시 1회 재시도) → 요약 → 저장·다시 만들기·취소 → 덮어쓰기 확인 → 저장(상태 파일 삭제 뒤, 켜진 인격이면 `onSaved`로 반영하고 기다림) |
| `src/ui/runOptions.ts` | `UiRunOptions`(`startupCommand`·`resume` 포함), `ChatUi` 타입(`prompter`·`asker`). 화면은 `HarnessSession`과 `HarnessEvent`만 본다. 명령 출력(`print`)과 세션 고르기(`pickSession`)는 화면이 제공한다 |
| `src/ui/plain.ts` | readline 화면(`--plain`, TTY가 아닐 때), 상태 줄(권한 모드 포함), 여러 줄 입력, 입력 기록, 권한 질문, 계획 승인 질문, Shift+Tab 모드 순환. 로직 없이 `HarnessEvent`를 그리기만 한다(서브에이전트는 `agent_start`를 들여 쓴 줄로, 부모 `parentAgentId` 아래로 한 단계씩 더 들이고, 그 도구는 그 아래 한 줄. 서브에이전트 글·생각·입력은 그리지 않음. `todo_update`는 "할 일 N개 중 M개 완료" 한 줄). Ink와 같이 쓰는 문구(`formatTokenCount`, 압축 결과 줄, 세션 머리, 서브에이전트 줄, 할 일 요약)도 둔다 |
| `src/ui/ink/index.tsx` | `createInkUi` — Ink 화면 생성·실행 (기본 화면) |
| `src/ui/ink/App.tsx` | Ink 화면 조립: 이벤트 구독, 입력·권한 흐름 |
| `src/ui/ink/transcript.ts` | `HarnessEvent` → 대화 상태 리듀서 (I/O 없음). 턴 진행(`startTurn`, 경과 시간·토큰, 압축 중). 서브에이전트는 `agent`·`agentTool` 항목(깊이는 `parentAgentId`로), 서브에이전트의 글·도구 끝은 상태를 바꾸지 않는다. `history`는 `historyLines`로, `todo_update`는 요약 한 줄. `/compact` 명령은 턴 없이 보내므로 `App`이 `compact_start`에서 턴을 연다 |
| `src/ui/ink/TranscriptView.tsx` | 대화 영역 그리기, 진행 표시 줄(응답 대기 표시: 도는 기호·"처리 중"(압축 중이면 "대화 압축 중")·경과 시간·토큰) |
| `src/ui/ink/InputBox.tsx` | 입력창 (Shift+Enter·`\` 여러 줄, 기록, 글자 단위 줄 넘김, 한글 IME를 위한 실제 커서 위치) |
| `src/ui/ink/PermissionDialog.tsx` | 도구 권한·계획 승인 질문 |
| `src/ui/ink/QuestionDialog.tsx` | AskUserQuestion 질문 창 (선택지, 복수 체크, 직접 입력은 입력창으로) |
| `src/ui/ink/SessionPicker.tsx` | `/resume` 세션 목록 창 (최신순, 제목·시간, 스크롤) |
| `src/ui/ink/PersonaPanel.tsx` | 입력창 위 캐릭터 패널(얼굴·수치 막대·최근 행동). 응답 글(서브에이전트 글 제외)에서 완성된 마지막 행동 줄을 고른다 |
| `src/ui/ink/StatusBar.tsx` | 하단 상태 줄 (폭 전체 배경 띠, 왼쪽 디렉터리·브랜치, 오른쪽 모델·모드·비용, 좁으면 디렉터리부터 자름) |
| `src/ui/ink/useBoxTop.ts` | 입력창 top 측정(실제 커서 위치용). 값이 바뀔 때만 setState — ink `useBoxMetrics`는 연속 갱신에서 "Maximum update depth"를 일으켜 쓰지 않는다 |
| `src/ui/ink/terminalSize.ts` | 터미널 폭 조회 (입력창 커서·diff 배경 폭·상태 줄 배치) |
| `src/main.ts` | 인자 처리와 조립. `--plain`이거나 stdin·stdout이 TTY가 아니면 plain 화면, 아니면 Ink 화면. 조립 순서는 기록 저장소(`createRecordStore`) → `createClaudeSdkRunner({ queryFn: query, baseOptions: buildBaseOptions })` → `createChatSession`(`HarnessSession`: 인격의 `hookHandlers`·시스템 append·이름, 성장 하네스 도구를 `extraTools`로). 시작 때 `migrateSdkSessions`를 백그라운드로 돌려(`startMigration`, 화면을 막지 않고 실패는 경고 한 줄, `findPersona`는 `findPersonaBySession`) 진행 여부를 `/resume`에 넘긴다. 권한 모드는 CLI → 설정 → `default`. `--persona`면 인격 런타임을 열어 하네스 세션과 화면에 넘긴다(인격 기록기는 같은 기록 저장소를 읽는다). `readApiKey()` 값으로 `createAnthropicModelClient({ apiKey })`를 한 번 만들어 `openPersona`·`/condition-create`·`/persona-create`에 넘긴다(조사 단계는 `query`). `--validate-persona <파일>`은 `--help`·`--version`처럼 `readApiKey()`보다 먼저 처리해 검사 결과만 내고 끝낸다(종료 코드·stderr 형식은 persona-lab과의 계약). 대기 중인 단계 제안이 있으면 시작 명령 `/relationship review`를 띄우되, `--resume` 고르기가 있으면 고르기가 먼저고 제안은 다음 세션으로 미룬다. stdin이 TTY가 아니면 띄우지 않는다(`chooseStartupCommand`의 `interactive`). 인격이 있으면 화면을 만든 뒤 `growthTools.bindAsker(growthAskerFor(...))`로 질문 창을 묶는다(TTY가 아니면 묶지 않음) |
| `scripts/promote.sh`, `scripts/rollback.sh` | 안정판 승격·되돌리기 |

## 명령

- `npm test` — 단위 테스트 (vitest)
- `npm run typecheck` — 타입 검사
- `npm run dev -- [옵션]` — 개발판 실행 (`tsx src/main.ts`)
- `npm run build` — `dist/` 빌드
- `npm run promote` — 현재 커밋을 안정판으로 승격 (`stable-N` 태그)
- `npm run rollback` — 안정판을 직전 태그로 되돌림

## 규칙

- 전역 `claud3` 명령은 안정판 worktree(`~/.local/share/claud3/stable`)를 가리킵니다. 이 저장소에서 고친 내용은 `npm run dev`로 확인합니다.
- 승격(`npm run promote`)과 되돌리기는 사용자가 요청할 때만 실행합니다.
- 자동 테스트에서 실제 API를 호출하지 않습니다. SDK는 `Session`의 `queryFn` 주입으로, 인격의 구조화 호출은 가짜 `ModelClient`(`test/fakeModelClient.ts`)로 대신합니다.
- API 키를 출력하거나 파일·로그에 남기지 않습니다. 키는 SDK 하위 프로세스의 `env`와 Anthropic 클라이언트 생성자로만 넘깁니다.
- 테스트를 먼저 쓰고 실패를 확인한 뒤 구현합니다(TDD). `any` 타입은 쓰지 않습니다.
- 사용자에게 보이는 문구는 한국어로 씁니다.
