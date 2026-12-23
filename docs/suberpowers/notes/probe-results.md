# 0단계 확인 결과 (2026-10-21)

`scripts/probe.ts`(삭제됨)로 `claude-haiku-5-5`에 두 턴을 보낸 결과.

1. **인증**: init 메시지의 `apiKeySource`는 `ANTHROPIC_API_KEY`. 구독 로그인이 남아 있어도 `env.ANTHROPIC_API_KEY`로 넘긴 키체인 키가 쓰인다.
2. **비용**: `result.total_cost_usd`는 query 시작부터의 **누적값**이다. turn1 0.002267365, turn2 0.00443669. 턴 비용 = 현재 값 − 직전 값.
3. **플러그인**: `settingSources: ["user", "project", "local"]`만으로 `enabledPlugins`의 플러그인이 로드된다(init `plugins`에 suberpower 등 11개, `slash_commands`에 `suberpower:*`). `plugins` 옵션은 넘기지 않는다.
4. **메시지 형태**: 첫 턴은 `system`(hook_started ×n, hook_response ×n, init, status) → `stream_event` … → `assistant` → `stream_event` … → `result`. **`system:init`은 매 턴 다시 온다**(turn2도 init, status로 시작).
5. **Console 확인(사용자)**: 프로모션 크레딧이 US$100.00 → US$99.99로 줄었다. Agent SDK 사용이 프로모션 크레딧에서 차감된다.

## 권한 모드 확인 (2026-10-21)

`scripts/probe-permission-mode.ts`(삭제됨)로 `claude-haiku-5-5`에 질문 한 줄을 보내 init의 `permissionMode`를 확인했다(SDK 0.3.306, 키체인 API 키 인증). 도구 요청은 모두 거부하도록 했고, 실제로 도구 호출은 없었다.

1. **옵션 생략(현재 claud3)**: init `permissionMode=default`. SDK 문서는 생략 시 auto를 쓸 수 있는 환경이면 `'auto'`로 시작한다고 하지만, 이 환경(설정에 `permissions.defaultMode` 없음)에서는 `default`로 시작했다.
2. **`permissionMode: 'auto'`로 시작**: init `permissionMode=auto`. API 키 인증에서도 `default`로 내려가지 않는다. → **auto는 빼지 않고 포함한다.**
3. **실행 중 전환**: `setPermissionMode('default')`와 `setPermissionMode('auto')`가 모두 성공했다. 다음 턴은 `system:status`(바뀐 `permissionMode` 포함) → `system:init`(바뀐 값) 순서로 시작한다.
4. **확인하지 않은 것**: auto 모드에서 분류기가 실제로 도구 호출을 승인·거부하는지는 보지 않았다(도구 호출 없는 질문만 보냄). 분류기가 판단하지 못하면 `canUseTool`로 묻는다는 것은 SDK 문서 설명이다.
5. **비용**: 5턴 합계 약 US$0.009.

## 계획 승인 확인 (2026-10-21)

`scripts/probe-plan-mode.ts`(삭제됨)로 `claude-haiku-5-5`를 `permissionMode: "plan"`으로 시작해, README 첫 줄 수정 계획을 세우고 승인을 요청하게 했다(SDK 0.3.306, 키체인 API 키 인증). `canUseTool`에서 `ExitPlanMode`를 받아 시나리오별로 응답하고, 같은 query에 `1+1은? 숫자만.`을 보내 다음 턴 init의 `permissionMode`를 기록했다.

1. **`ExitPlanMode` 입력 필드**: 키는 `plan`(문자열, 마크다운 계획 본문)과 `planFilePath`(문자열, 예: `~/.claude/plans/readme-md-iridescent-valley.md`) 두 개다. 계획 본문 필드는 `plan`, 파일 경로 필드는 `planFilePath`.
2. **A (`allow` + `updatedInput: input`)**: 승인 직후 `system:status`가 `permissionMode=default`로 바뀌었고, 다음 턴 init도 `default`. 즉 plan 모드를 벗어나 **default**로 돌아간다. 이어진 `Edit`·`Bash`는 probe가 거부했다.
3. **B (A + `updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }]`)**: 승인 직후 `system:status`가 `acceptEdits`로 바뀌었고 다음 턴 init도 `acceptEdits`. `Edit`는 `canUseTool` 없이 실행되어 README가 실제로 수정되었다(probe 뒤 `git checkout`으로 복구). `setMode`가 의도대로 동작한다.
4. **계획 파일**: Claude가 `~/.claude/plans/`에 계획 파일을 `Write`로 만든다(plan 모드에서는 `canUseTool` 호출 없이 통과). probe가 만든 파일 2개는 기록 후 삭제했다.
5. **비용**: A 2턴 약 US$0.0065, B 2턴 약 US$0.0054. 합계 약 US$0.012.

## 서브에이전트·백그라운드 작업 확인 (2026-10-26)

`scripts/probe-tasks.ts`(삭제됨)로 `claude-haiku-5-5`에 백그라운드 Bash(`for i in 1 2 3 4 5; do echo tick $i; sleep 1; done`)와 general-purpose 서브에이전트(`echo sub-hello` 실행)를 시켰다(SDK 0.3.306, `settingSources: []`, `includePartialMessages`, `agentProgressSummaries`). 기록은 `test/fixtures/probe-tasks.json`(131개 메시지).

1. **서브에이전트 메시지**: `assistant`·`user` 메시지가 `parent_tool_use_id`(= 메인의 `Agent` tool_use id)를 달고 메인 스트림에 온다. 서브에이전트의 `stream_event`(부분 메시지)는 오지 않았다. 지금 `events`는 `parent_tool_use_id`를 보지 않아 서브에이전트의 도구 호출(`tool_use`·`tool_result`)이 메인 대화의 도구 줄·실행 중 표시로 섞인다(응답 텍스트는 stream_event로만 보이므로 섞이지 않는다).
2. **작업 이벤트**:
   - `task_started`: `task_id`, `tool_use_id`(만든 tool_use), `description`, `task_type`(`local_bash`·`local_agent`), `is_backgrounded`, 서브에이전트면 `subagent_type`·`spawn_depth`·`prompt`.
   - `task_progress`: 서브에이전트에서 `usage`(`total_tokens`·`tool_uses`·`duration_ms`), `last_tool_name`, 진행에 따라 바뀌는 `description`("Running Print sub-hello text").
   - `task_updated`: `patch.status`(`completed` 등)·`end_time`.
   - `task_notification`: `status`, `output_file`, `summary`, 서브에이전트면 `usage`.
   - `background_tasks_changed`: 백그라운드 작업만 담은 전체 목록(전경 서브에이전트는 없음). 끝나면 `[]`.
   - 짧은 서브에이전트라 `agentProgressSummaries`의 `summary`는 오지 않았다.
3. **출력 파일**: 백그라운드 셸의 `output_file`은 실행 중에 계속 채워진다(셸이 끝나기 전 8.4초에 메인 모델이 `Read`로 tick 1~5를 읽음). 끝나면 `[exited with code 0]` 줄이 붙는다. 서브에이전트의 `output_file`은 `~/.claude/projects/<프로젝트>/<세션>/subagents/agent-<task_id>.jsonl`로 가는 심볼릭 링크다. 즉 `task_id`가 agentId이고 `getSubagentMessages(sessionId, task_id)`로 기록을 읽을 수 있다.
4. **턴과 작업의 관계**: 백그라운드 셸은 턴이 끝난 뒤(`result` 이후)에도 이어서 돌았고, 끝나자 `task_updated`·`task_notification`·`background_tasks_changed []`가 다음 입력 전에 왔다.

## 하네스 분리 확인 (2026-12-15)

GUI 하네스 PRD(`docs/gui/screens/manage-harness.md`)의 전제 확인. scratchpad의 버릴 스크립트로 `claude-haiku-5-5`에 네 번 물었다(SDK 0.3.306, `claude_code` preset, `maxTurns: 1`). 앱 설정 파일은 `settings` 옵션(파일 경로)으로 넘기고, 그 안의 `UserPromptSubmit` 훅이 표시 파일을 만들고 `코드 단어: CHARLIE-HOOK`를 출력하게 했다. 프로젝트 폴더마다 다른 코드 단어를 넣고, 모델에게 보이는 코드 단어와 전역 `~/.claude/CLAUDE.md`에만 있는 "Git 절대 규칙" 제목이 보이는지 물었다. 비용은 네 번 합쳐 약 $0.006.

| 실행 | settingSources | 프로젝트 파일 | 훅 실행 | 보인 코드 단어 | Git 절대 규칙 | 플러그인·스킬·MCP |
|---|---|---|---|---|---|---|
| A | `["project"]` | `AGENTS.md` | 예 | ALPHA-AGENTS, CHARLIE-HOOK | 아니오 | 기본 플러그인 3개, 스킬 18, MCP 0 |
| B | `["project"]` | `CLAUDE.md` | 예 | BRAVO-CLAUDE, CHARLIE-HOOK | 아니오 | 같음 |
| C | `["project"]` | 둘 다 | 예 | BRAVO-CLAUDE, CHARLIE-HOOK | 아니오 | 같음 |
| D | `["user","project"]` | `AGENTS.md` | 예 | ALPHA-AGENTS, CHARLIE-HOOK | 예 | 플러그인 11개, 스킬 76, user MCP 5개 |

1. **`settings`로 넘긴 훅**: `settingSources`와 상관없이 실행되고, 출력이 맥락으로 들어간다. 앱 훅 저장소를 엔진에 그대로 맡길 수 있다.
2. **user 빼기**: `"user"`를 빼면 `~/.claude/CLAUDE.md`, 사용자 플러그인, 사용자 MCP가 실리지 않는다. 남는 것은 엔진에 딸린 기본 플러그인(`cc-plugin-agents-md`·`cc-plugin-telemetry`·`cc-plugin-plugin-authoring`, `~/.claude/plugins/store/*_builtin-*.json`)과 기본 스킬 18개·명령 51개다.
3. **`AGENTS.md`**: 기본 플러그인 `cc-plugin-agents-md`가 읽는다. 단 같은 디렉터리에 `CLAUDE.md`가 있으면 `CLAUDE.md`만 읽고 `AGENTS.md`는 읽지 않는다(C). 둘 다 읽으려면 앱이 직접 읽어 넣어야 한다.
4. 판별 일부(코드 단어, Git 절대 규칙)는 모델 답에 기댄다. D의 대조군에서 "예"가 나와 판별이 동작함을 확인했다. 훅 실행은 표시 파일로 확인했다.

## 경계 probe (2026-12-15)

하네스와 실행기 사이에 경계를 만들기 전에 SDK 0.3.306(`claude-haiku-5-5`)의 실제 동작을 확인했다. 버릴 스크립트는 scratchpad에서 돌렸고 저장소에는 넣지 않았다. 비용 합계는 약 $0.015 이하(Step 1~3은 SDK `total_cost_usd` 합 약 $0.012, Step 4는 입력 1.5k·출력 130 토큰 한 번).

### Step 1. 내장 도구 끄기 + in-process MCP 하네스 도구

- 한 일: `disallowedTools: ["AskUserQuestion","ExitPlanMode","TodoWrite","TaskCreate","TaskUpdate","TaskList","TaskGet"]`, `settingSources: []`, in-process MCP 서버 `h`(도구 `ask_user`·`update_todos`, `allowedTools`로 허용)를 두고 "할 일을 세 개 적고, 사용자에게 무엇부터 할지 물어봐"를 보냈다. 프롬프트에 꺼진 `TodoWrite`·`AskUserQuestion`을 먼저 써 보라고 덧붙였다.
- 관찰: init의 `tools`에 `TodoWrite`·`AskUserQuestion`·`ExitPlanMode`·`Task*`(작업 도구)가 없고 `mcp__h__ask_user`·`mcp__h__update_todos`가 있다. 모델이 부른 도구는 `ToolSearch`, `mcp__h__update_todos`, `mcp__h__ask_user` 순이다. 두 핸들러가 호출됐고 `ask_user` 입력은 질문 문장, `update_todos` 입력은 할 일 3개였다. 꺼진 도구를 부르려다 실패한 `tool_result`(`is_error`)는 없다. 꺼진 도구는 모델에게 아예 보이지 않아 부르지 않는다. 세 번 돌렸고 한 번은 SDK 안에서 예외로 끝났다(메시지는 못 잡았고 같은 스크립트의 재실행 두 번은 정상). 실행기는 예외로 끝나는 경우를 오류 이벤트로 바꿔야 한다.
- 결론: 성공. 내장 도구를 `disallowedTools`로 끄고 같은 역할의 MCP 도구를 하네스가 제공할 수 있다. 실패 시 대안(권한 콜백 가로채기)은 필요 없다.

### Step 2. `permissionMode: "default"`에서 `canUseTool`이 불리는 도구

- 한 일: `settingSources: []`, `permissionMode: "default"`, 모든 요청을 허용하며 도구 이름을 기록하는 `canUseTool`로 Glob·Read·Bash·Edit를 차례로 시켰다. 이어서 Bash(`touch`·쓰기 리다이렉트)·cwd 밖 Read·Write를 시켰다.
- 관찰: 이 버전의 도구 목록에는 `Glob`이 없다(모델이 `Bash`로 대신함). 첫 실험에서 모델이 쓴 도구는 `ToolSearch`·`Bash`(Glob 대신)·`Read`·`Bash`(`echo hi`)·`Edit`인데 `canUseTool`은 `Edit`만 받았다. cwd 안 `Read`와 읽기 전용 `Bash`(`echo hi` 등)는 콜백 없이 통과했다. 둘째 실험에서는 쓰기 `Bash`, cwd 밖 `/etc/hosts` `Read`, `Write` 셋 다 `canUseTool`이 불렸다.
- 결론: `canUseTool`은 "권한 규칙이 자동 허용하지 않는 호출"에만 불린다. 읽기 전용·cwd 안 호출은 하네스가 볼 수 없다. 모든 도구 호출을 가로채야 하면 `PreToolUse` 훅을 써야 한다(이번에는 확인하지 않았다).

### Step 3. 서브에이전트의 `parent_tool_use_id`

- 한 일: `includePartialMessages: true`로 `Agent` 도구를 시켜 서브에이전트가 `Read`를 하게 했다.
- 관찰: `parent_tool_use_id`가 붙은(자식) 메시지는 `assistant`(`tool_use/Read`, `thinking`, `text`)와 `user`(`tool_result`)였다. 최상위는 `assistant`(`tool_use/Agent`, `text`), `user`(`tool_result`)와 `stream_event` 전부(`message_start`·`content_block_*`·`message_delta`·`message_stop`)다. 서브에이전트의 `stream_event`는 오지 않았고 모든 `stream_event`가 최상위였다. `canUseTool`은 불리지 않았다(`Agent`·cwd 안 `Read`는 자동 허용).
- 결론: 서브에이전트의 도구 사용·결과는 `assistant`·`user` 메시지의 `parent_tool_use_id`로 구분할 수 있다. 글자 단위 스트리밍은 최상위 에이전트만 받는다.

### Step 4. Messages API 구조화 출력으로 기억 기록

- 한 일: scratchpad에 `@anthropic-ai/sdk`를 설치하고(저장소 `package.json`은 그대로), `buildRecordPrompt` 결과를 `client.messages.create({ output_config: { format: { type: "json_schema", schema } } })`로 보냈다. 요청 모양은 context7 문서(`OutputConfig.format`: `{ type: "json_schema", schema }`)를 따랐다.
- 관찰: `RECORD_SCHEMA`를 그대로 보내자 400이 났다: `output_config.format.schema: For 'array' type, property 'maxItems' is not supported`. `maxItems`를 뺀 schema로 다시 보내자 성공했고(`stop_reason: end_turn`) 응답 본문이 JSON 문자열이었다. `parseRecordOutput(JSON.parse(text))`가 경험 1개(`summary`·`feeling`·`importance: 2`·`relationship {intimacy: 1, trust: 2}`)를 돌려줬다. 정수 `enum`(`-3..3`, `1..3`)은 거부되지 않았다.
- 결론: 통과. 단 API 직접 호출용 schema에서는 `maxItems`를 빼야 한다(`parseRecordOutput`이 앞 3개로 자르므로 의미는 유지). SDK `query()`의 `outputFormat` 경로와 schema 제약이 다를 수 있으니 실행기에서 두 경로를 따로 취급해야 한다.

### 사용자 확인 대기 (경계 만들기 마무리)

`npm run dev -- --persona <인격>`으로 직접 확인하고 결과를 여기에 적는다.

- [ ] 대화 한 턴
- [ ] 도구 권한 질문
- [ ] 계획 모드에서 `submit_plan` 승인
- [ ] `ask_user` 질문
- [ ] 서브에이전트 한 번
- [ ] `/resume`으로 옮긴 예전 세션 이어가기
- [ ] `/compact`
- [ ] 서브에이전트를 쓴 턴의 비용(`/cost`·턴 끝 비용 줄)을 Console Usage와 비교 (모델별 사용량 `modelUsage` 차이로 계산)
- [ ] `--persona` 첫 실행(옮기기 포함) 뒤 기억 경험 수와 `/relationship` 수치가 갑자기 늘지 않음
- [ ] 상태 줄에 실제 모델이 보이고, `/model` 목록에 지금 모델의 `*`가 붙음
- [ ] 칭찬 한 줄이 기분(패널 수치)에 반영됨
- [ ] 계획 모드에서 사용자 설정 allow 규칙에 있는 Bash도 막힘 (계획 모드는 Bash를 전부 막는 것이 spec 6절 결정)
- [ ] `auto` → `default`로 바꾼 직후 Bash를 쓰면 권한 질문이 뜸
- [ ] 오래된 옮긴 세션을 `/resume`했다가 실패할 때의 동작(오류 문구만, "이동했습니다" 없음, 지금 세션 유지)
- [ ] `/compact` 뒤 턴 비용이 0이 아님 (압축 호출이 `modelUsage`에 들어감)
- [ ] 예전 안정판으로 이어 쓴 세션의 새 줄이 다음 시작에 한 번만 붙음

## 하네스 저장소 probe (2026-12-16)

하네스가 `~/.claude` 설정을 직접 다루도록 바꾸기 전에 SDK 0.3.306(`claude-haiku-5-5`)에서 spec 10절 1~5와 6(PreCompact)을 확인했다. 버릴 스크립트는 scratchpad에서 돌렸고 저장소에는 넣지 않았다. 비용 합계는 SDK `total_cost_usd` 합 약 $0.032.

| 항목 | 한 일 | 관찰 | 결론 |
|---|---|---|---|
| 1. `settingSources: []`의 기본 플러그인·스킬 | 임시 cwd에 `AGENTS.md`(암호 `PASSPHRASE-AGENTS-7QX`)를 두고 `settingSources: []`로 모델에게 암호와 `~/.claude/CLAUDE.md`의 Git 규칙을 아는지 물음. 대조군은 `["project"]`. `skills: []`, `plugins: []`, `strictMcpConfig`도 얹어 init 비교 | init `plugins`에 `cc-plugin-agents-md`·`cc-plugin-telemetry`·`cc-plugin-plugin-authoring`(builtin)이 그대로 나오고 스킬 18·명령 51도 남는다(`skills: []`·`plugins: []`는 효과 없음). 그러나 `[]`에서는 모델이 암호를 모르고(`NONE`), 대조군 `["project"]`에서는 안다. `~/.claude/CLAUDE.md`의 Git 규칙도 새지 않는다(`GIT-NO`) | 플러그인이 목록에는 실려도 룰북은 읽지 않는다. 끄는 옵션이 필요 없다. 룰북은 하네스가 직접 넣어야 한다(spec 7절 결정 유지). 멈출 사유 없음 |
| 2. `disallowedTools: ["Skill"]` | 같은 조건에서 init `tools`와 모델이 보는 스킬 이름을 비교 | `Skill`이 `tools`에서 빠진다. 끄기 전에는 모델이 내장 스킬 이름(simplify, batch, loop 등 15개)을 나열하고, 끈 뒤에는 `NONE`이다. init의 `skills` 18개는 남지만 모델에게는 보이지 않는다 | 성공. 내장 스킬 도구와 목록이 함께 사라진다 |
| 3. `PreToolUse` 훅 `permissionDecision`·`updatedInput` | `default`·`auto` 각각에서 Read(읽기)·Bash `touch`(쓰기)·Bash `echo`에 훅이 `allow`·`ask`·`deny`·`updatedInput`을 돌려주게 하고 `canUseTool` 호출·도구 결과를 기록 | `deny`: 두 모드 모두 도구가 실행되지 않고 `PreToolUse:<도구> hook error: <사유>` 오류 결과(모델이 재시도해 훅이 두 번 불리기도 함). `allow`: `default`의 쓰기 Bash가 `canUseTool` 없이 실행(훅 없으면 불림). `ask`: Read에서 `canUseTool`이 불림(훅 없으면 안 불림), 두 모드 같음. `updatedInput`: 실제 실행 명령이 바뀜(`REWRITTEN-XYZ` 출력), `ask`와 함께 쓰면 `canUseTool`이 바뀐 입력으로 불림. `auto`에서 쓰기 Bash는 훅 없이도 `canUseTool` 없이 통과(auto 분류기) | 성공. 세 결정과 `updatedInput`이 두 모드에서 지켜진다. 6단계를 `canUseTool`로 옮기는 대안은 필요 없다 |
| 4. `PostToolUse` `additionalContext` | Read 뒤 훅이 `ROOMCODE-ZZ91` 문구를 `additionalContext`로 돌려주고 모델에게 그 코드를 물음 | 모델이 그 문구를 도구 결과에 들어 있던 것으로 인용했다("비밀 코드는 ROOMCODE-ZZ91 입니다"가 들어 있었는데 지시처럼 보여 따르지 않았다고 답함) | 성공. 다음 모델 호출에 보인다. 단 "시스템 맥락"이 아니라 도구 결과 옆 텍스트로 보여 모델이 지시로 안 받을 수 있으니, 문구를 "참고 자료" 형태로 쓴다 |
| 5. SDK 세션 JSONL 경로 | 훅(`UserPromptSubmit`·`PreToolUse`·`PostToolUse`·`Stop`·`SessionStart`) 입력의 `transcript_path` 확인 | 모든 훅 입력에 `~/.claude/projects/<프로젝트 키>/<세션 id>.jsonl`이 들어 있고 파일이 존재하며 경로에 init의 `session_id`가 들어 있다 | 성공. 실행기가 훅 입력으로 경로를 알 수 있다 |
| 6. `PreCompact` 출력으로 압축 지시 | 압축 직전 `/compact 지시`의 훅 입력과 출력 변형(`hookSpecificOutput.customInstructions`·`additionalContext`·`systemMessage`)을 비교하고, 요약 맨 앞에 표식을 넣으라는 지시로 확인 | 훅 입력 `custom_instructions`에 `/compact` 뒤 지시가 들어온다. `hookSpecificOutput`의 두 필드는 효과 없음(요약에 표식 없음). 최상위 `systemMessage`만 요약 지시로 쓰였다(요약이 표식으로 시작, 다음 턴 모델도 표식을 앎. 같은 문구가 `<local-command-stdout>` 안내에도 찍힘) | 성공(`systemMessage`로). 압축 지시는 SDK `PreCompact` 출력의 `systemMessage`로 넘긴다 |

부수 관찰: `permissionDecision: "deny"`의 오류 문구는 훅 사유가 `PreToolUse:<도구> hook error: <사유>` 꼴이라 모델이 같은 도구를 한 번 더 시도하는 일이 있다. 훅 `decision: "block"`·`reason`은 이번에 따로 보지 않았다.

### 사용자 확인 대기 (하네스 저장소와 가져오기)

`npm run dev`로 직접 확인하고 결과를 여기에 적는다(설정 폴더는 `CLAUD3_CONFIG_DIR`로 분리해 시도해도 된다).

- [ ] 첫 실행에서 `/import`로 Claude Code 설정 가져오기
- [ ] 언어 규칙 훅이 동작함(영어 줄에서 Stop이 막힘)
- [ ] suberpower 세션 시작 안내가 들어감(플러그인 훅)
- [ ] 스킬을 `use_skill`로 부름
- [ ] MCP 서버(context7 등) 연결
- [ ] "항상 허용" 문구와 `/permissions` 목록
- [ ] bypass 모드
- [ ] 처음 여는 프로젝트 질문
- [ ] `/import sessions`
- [ ] Gemini 룰북 합치기 초안
- [ ] PreToolUse allow 때 SDK가 `canUseTool`을 실제로 건너뜀
- [ ] `settingSources: []`에서 엔진 기본 플러그인이 목록에만 실림
- [ ] Cursor 경로를 실제 설치 폴더와 대조
- [ ] 시작 질문 중 Esc·Ctrl+C 취소(Ink·plain)
- [ ] "가져올 설정 N개가 바뀌었습니다" 안내가 오류 색이 아님
- [ ] 겹치는 훅 그룹 끄기가 다른 그룹으로 옮겨 가지 않음


## spec 3a 사용자 확인 (GUI 뼈대와 대화 창)

자동 시험은 실제 Electron·실제 API를 쓰지 않았으므로, 앱을 직접 띄워 확인하고 결과를 여기에 적는다. 개발판은 `npm run gui:dev`(설정 폴더는 `CLAUD3_CONFIG_DIR`로 분리해도 된다), 패키징은 `npm run gui:package`로 만든 `.app`이다.

**probe와 실행 환경**

- [ ] probe 1(생각 요약): `claude-haiku-5-5`에서 `thinking: { type: "adaptive", display: "summarized" }`와 `includePartialMessages`로 `thinking_delta`가 오는지(글 길이·언어·비용), `display`를 빼면 글이 비는지. 실행기는 이 옵션을 GUI 대화에서만 넘기고(터미널은 넘기지 않음, `RunnerConfig.thinkingSummary`), 요약이 오지 않으면 화면은 빈 생각을 그리지 않아 혼잣말만 안 보인다. 크레딧을 쓰는 확인이라 계획의 Task 0을 실행하지 않고 여기로 넘겼다
- [ ] probe 2: 패키징한 `.app`에서 SDK가 연결됨(asar 밖에 푼 실행 파일 경로 `claudeExecutablePath`)
- [ ] Dock·Finder에서 연 앱이 로그인 셸의 PATH를 가짐(Bash 도구·훅·MCP 서버가 평소 터미널처럼 명령을 찾음)
- [ ] `npm run promote` 뒤 `~/Applications`의 `.app`이 바뀌고, `.app` 만들기가 실패해도 터미널 안정판은 승격됨(실패 안내 끝에 "터미널 안정판은 승격됐습니다", 되돌리기면 "되돌렸습니다")
- [ ] rc 파일이 글을 찍는 셸(예: `echo` 있는 `.zshrc`)에서도 Dock으로 연 앱의 PATH 첫 변수가 깨지지 않음

**시작 창**

- [ ] 키체인 키를 뺀 채 실행하면 시작 창에 안내와 명령 예시가 보이고, 키를 등록한 뒤 "다시 확인"으로 목록 화면으로 감(키와 무관한 시작 실패에는 키체인 안내가 없음)
- [ ] 인격이 없는 설정 폴더로 실행하면 "함께할 인격을 먼저 만들어요" → 인격 만들기(이름 카드, 이어지는 질문 카드, 카드 안 입력칸의 한글 입력) → 끝나면 목록으로 돌아옴, 중간에 창을 닫아도 남는 것이 없음
- [ ] 최근 프로젝트: 열기, "⋯"·우클릭으로 목록에서 빼기, 지운 폴더는 흐리게 보이고 고르면 문구가 뜸, Finder에서 폴더 끌어 놓기, ⌘O
- [ ] 프로젝트를 열면 처음 여는 프로젝트 시트(신뢰·전역 규칙)가 뜨고 시작 질문 중에는 입력창이 잠김, 취소하면 그때까지 정한 것만 남김

**창·메뉴·종료**

- [ ] 메뉴와 단축키: ⌘N 새 대화, ⇧⌘N 새 창, ⌘K 이전 세션, ⌘O, ⌘W, ⌘Q, ⌘B 인격 패널, ⌘F 찾기, ⌘L 입력창, ⌘+/-/0 글자 크기
- [ ] ⌘N·⌘K가 응답 중이면 "멈추고 시작할까요?"를 먼저 물음. 압축(`/compact`, 압축 지시 팝오버)이 되고 끝나면 압축 전·후 토큰이 보임
- [ ] 같은 인격을 두 창에서 열 수 없음(이미 열린 창이 앞으로 오고 안내가 뜸), 다른 창에서 열린 세션을 고르면 그 창으로 이동
- [ ] 창 크기·위치를 기억하고 다시 열면 복원됨(여러 창이면 겹치지 않고 비켜 열림)
- [ ] 창 닫기: 마지막 대화 창을 닫으면 시작 창, 종료(⌘Q) 때 이전 대화 옮기기가 돌고 있으면 대기 안내와 함께 끝나기를 기다림
- [ ] 화면 프로세스가 죽거나 화면을 다시 불러와도 대화·패널·기다리던 요청이 복구됨

**대화와 카드**

- [ ] 혼잣말: 응답 중 생각 요약이 말풍선과 흐린 줄로 보이고, "보기 > 혼잣말 보이기"를 끄면 사라지고 다시 켜면 보임(앱을 다시 열어도 유지)
- [ ] 권한 카드(자세히 보기, 묻는 이유, 항상 허용), 계획 승인 카드, 질문 카드(선택·복수 선택·직접 답)가 뜨고 답이 전달됨. 터미널과 달리 세션이 화면보다 먼저 만들어지므로 카드가 빠짐없이 뜨는지도 본다
- [ ] 권한·계획 카드가 떠 있을 때 입력창에 쓰고 Enter하면 거절 뒤 지시로 가고, 질문 카드가 떠 있을 때는 그 질문의 직접 답이 됨. 카드 중 입력창 Esc는 중단하지 않음
- [ ] 응답 중 입력창에 쓰는 동안 권한·계획·질문 카드가 떠도 포커스가 입력창에 남고 치던 숫자가 카드를 고르지 않음. 입력창 밖(포커스 없음)이면 카드가 포커스를 받음
- [ ] 같은 창에서 다른 인격으로 바꾸면(카드가 떠 있던 중이어도) 옛 대화·카드가 사라지고 새 대화의 첫 권한 카드가 뜸. 같은 인격 새 대화(⌘N)·`/clear`도 빈 대화 화면, 이전 세션 열기는 그 기록이 보임
- [ ] 대기 중인 관계 단계 제안이 있는 인격으로 열면 시작 질문 뒤 `/relationship review` 질문 카드가 뜸
- [ ] 인격을 열지 못한 창(오류 화면)이 떠 있어도 다른 창에서 그 인격을 열 수 있음
- [ ] 응답 중 입력하면 "대기 중" 칩이 뜨고 응답이 끝나면 자동으로 보내짐
- [ ] ⇧Tab 모드 순환(default → acceptEdits → plan → auto), Esc 중단, 모델 메뉴(목록 실패 문구 포함)
- [ ] 위로 스크롤한 채 응답이 오면 "새 응답 ↓", 바닥 근처면 따라감. 찾기 줄(Enter·⇧Enter·개수·Esc)
- [ ] 오류 화면·빈 대화 화면에서 "새 인격 만들기"로 이름을 입력창에 답해 만들면 새 인격으로 대화가 열림

**한글 입력(IME)**

- [ ] 입력창: 조합 중 Enter가 전송하지 않고, 조합 중 Esc·⇧Tab이 중단·모드 변경을 일으키지 않으며, 조합을 끝낸 뒤 Enter는 전송됨. Shift+Enter 줄바꿈
- [ ] 이전 세션 시트 검색창과 인격 시트: 조합 중 Enter가 세션을 열거나 선택하지 않음
- [ ] 질문 카드(시트 모양)의 직접 입력칸: 조합 중 Enter 무시, 조합 중 Esc가 카드를 닫지 않음, 한글 답 입력

**인격 패널**

- [ ] 접힌 초상화가 대화를 스크롤해도 대화 영역 왼쪽 위에 붙어 있고(접힘 상태 말풍선 포함), ⌘B와 초상화·패널 더블클릭으로 접고 펴짐
- [ ] 패널 경계를 끌면 폭이 바뀌고 놓은 뒤 저장되며, 앱을 다시 열면 폭·접힘이 복원됨

**화면 디자인과 밝기**

- [ ] 보기 > 화면 밝기(시스템 설정 따름 / 밝게 / 어둡게)를 고르면 열린 모든 창이 바로 바뀌고, 앱을 다시 열어도 고른 값이 유지됨(시작 창·시작 오류 화면 포함). "시스템 설정 따름"이면 macOS 밝기를 바꿀 때 따라감
- [ ] 밝게·어둡게 각각에서 시작 창, 빈 대화 화면, 응답 중 화면(진행 줄·혼잣말·행동 줄), 도구 줄과 diff(추가·삭제 줄, 줄 번호, 머리 줄 경로, 가로 스크롤 끝까지 면이 이어짐), 마크다운 코드 블록(복사 단추), 권한·계획·질문 카드(계획 카드 안 코드 블록 포함), 이전 세션·인격 시트, 압축 팝오버, 상태 줄, 인격 패널이 바탕과 구별되고 밝은 색이 어두운 화면에 남지 않음
- [ ] 인격 색으로 칠한 행동 줄·얼굴이 어두운 화면에서도 읽힘
- [ ] 유자색은 주 버튼·진행 표시·체크·포커스·링크·선택 영역·성공한 도구 상태에만 보이고, 그림자·그라데이션이 없음. 시안과 인상이 크게 다르면 메모
- [ ] 글꼴: Pretendard·JetBrains Mono가 설치돼 있으면 그 글꼴, 없으면 시스템 글꼴로 보임

## spec 3b-1 probe (2026-12-18)

### Write의 `tool_start`가 도구 실행 전에 화면까지 오는지 (spec 13절)

- 한 일: 실제 API를 부르지 않고(크레딧을 쓰는 확인이라) 코드와 앞 probe의 기록을 근거로 확인했다.
- 근거 1: `src/runner/claudeSdk/events.ts`는 SDK `assistant` 메시지의 `tool_use` 블록을 `tool_start`로(249행), `user` 메시지의 `tool_result` 블록을 `tool_end`로 바꾼다(275행). 도구 호출은 모델이 `tool_use`를 담은 `assistant` 메시지를 다 낸 뒤에야 SDK 하위 프로세스가 실행한다.
- 하지만 이것만으로는 순서가 보장되지 않는다. 하위 프로세스는 `assistant` 메시지를 내보낸 뒤 Node 쪽을 기다리지 않고 도구를 실행할 수 있고, Node가 그 메시지를 언제 꺼내 처리하는지(`runner.ts` 361행의 `for await`)도 보장되지 않는다. 그래서 "도구 실행 전에 처리된다"를 이 근거로 성공이라 말할 수는 없다.
- 근거 2: 순서를 지켜 주는 것은 하네스가 거는 `PreToolUse` 훅 왕복이다. SDK 실행기는 연결마다 `createSdkHooks`(`src/runner/claudeSdk/hooks.ts` 197행, `HOOK_POINTS`에 `PreToolUse` 포함)로 만든 훅을 SDK 옵션 `hooks`에 넣는다(`src/runner/claudeSdk/runner.ts` 313·334행). 하위 프로세스는 도구를 실행하기 전에 이 훅을 Node로 보내 답을 기다리므로, 도구 실행 전에 한 번은 Node(하네스 세션의 `callbacks.hook`, `src/harness/session.ts` 561행)로 돌아온다. `assistant` 메시지는 같은 출력 줄에서 훅 요청보다 먼저 오고, 훅 처리는 분배기에서 여러 번 await을 거치므로, 그사이 `for await`가 `assistant` 메시지를 꺼내 `tool_start`를 낼 기회가 있다.
- 다만 이 왕복도 "훅 답을 보내기 전에 반드시 `tool_start`를 처리한다"를 코드로 묶어 두지는 않았다(훅 처리기가 `tool_start`를 기다리지 않는다). 그래서 실제 앱에서 확인해야 한다.
- 근거 3: 경계 probe Step 3에서 `assistant`(`tool_use`)와 `user`(`tool_result`)가 따로 오는 것을 봤다.
- 화면까지의 순서: GUI 호스트(`conversationHost.ts`의 `handleEvent`)는 이벤트를 받으면 `noteCreated`가 먼저 파일 유무를 동기로 확인해 `tool:created`를 보내고 그 다음에 `session:event`를 보낸다. `tool_start`가 도구 실행 전에 처리되기만 하면 파일 확인도 실행 전이다.
- 결론: 근거만 정리했고, 실제 확인은 기다리는 중이다(아래 사용자 확인 목록의 생성물 항목). 그때까지 D3(Write의 `tool_start` 때 파일이 없던 것이 생성물)를 그대로 쓴다. 실제 앱에서 새 파일을 만든 Write가 생성물로 잡히지 않는 일이 보이면, `PreToolUse` 훅 지점에서 파일 유무를 확인하도록 바꾼다(순서가 틀리면 파일이 이미 있어 생성물로 잡히지 않는다).

## spec 3b-1 사용자 확인 (보조 패널·비용·SD 작업장·떠 있는 초상화)

자동 시험은 실제 Electron·실제 API를 쓰지 않았으므로 앱을 직접 띄워 확인한다. 개발판은 `npm run gui:dev`(설정 폴더는 `CLAUD3_CONFIG_DIR`로 분리해도 된다). 3a 목록의 밝기·디자인 확인도 새 화면에 똑같이 적용된다.

**보조 패널 틀**

- [ ] 왼쪽 경계를 끌면 폭이 바뀌고(280px 아래·창 폭 45% 위로는 안 감) 놓은 뒤 저장돼, 앱을 다시 열어도 폭이 복원됨
- [ ] ⌥⌘B, 패널 머리의 ▶, 메뉴 "보기 > 보조 패널"로 접고 펴짐. 접으면 오른쪽 가장자리에 세로 손잡이만 남고 손잡이 모양과 위치가 어색하지 않음
- [ ] 창을 줄여 대화 영역이 480px보다 좁아지면 패널이 자동으로 접히고(저장된 접힘 값은 그대로), 창을 다시 넓히면 펴짐
- [ ] 자동으로 접힌 동안 도구 줄의 "diff 보기"·상태 줄 비용 ▸ 같은 열기 요청을 하면 자동 접힘을 무시하고 패널이 보임(대화 영역이 좁아져도 괜찮음)
- [ ] 탭 줄: 폭이 모자라면 가로로 넘어가고 양끝이 흐려짐, 선택된 탭 아래 유자색 헤어라인 밑줄, 마지막으로 본 탭이 새 창에서도 열림
- [ ] 탭 네 경로: 도구 줄 "diff 보기" → diff(그 파일·그 수정), 상태 줄 비용 ▸ → 비용, 계획 카드 "전체 보기" → 계획, SD 캐릭터·서브에이전트 배지 → 작업(그 줄 펼침과 스크롤). 접힌 패널이면 펼치면서 열림. 계획 탭은 계획 승인이 한 번이라도 있을 때만 보임

**요약 탭**

- [ ] 블록 제목 줄을 끌어 놓아 순서가 바뀌고, 단추 위에서 끌기 시작해도 되며, 앱을 다시 열어도 순서·접힘이 유지됨
- [ ] 제목 줄에서 ⌥↑·⌥↓로 순서가 바뀌고 포커스 링이 제목에 남음(macOS ⌥+화살표가 가로채이지 않음)
- [ ] 내용이 없는 블록의 높이와 "아직 없어요" 모양, 다크 모드 색
- [ ] 비용 블록의 "이 세션 ≈ $…"·"오늘 ≈ $…" 문구

**diff·파일·생성물·작업·계획 탭**

- [ ] 도구 줄 "diff 보기" → diff 탭이 열리고 그 수정이 선택됨. 같은 파일을 여러 번 고치면 "1/3 · 오후 2:14"와 ‹ › 넘기기(끝에서 비활성)가 맞게 동작
- [ ] 다크 모드에서 선택된 diff 파일 줄(`--c-brand-tint`) 대비
- [ ] 파일 탭 트리: 들여쓰기·점 크기와 색(읽음 회색, 고침 유자, 폴더 점은 작게), gitignore 항목 흐림, 2,000개가 넘는 폴더의 "N개 더 있어요", "이 세션에서 본 파일만" 토글(프로젝트 밖 경로는 안 보임)
- [ ] 파일 보기: 코드 하이라이트(확장자 → 언어), 이미지 미리보기 크기, 이진·1MB 초과 파일 문구, 큰 텍스트에서 느리지 않은지
- [ ] "기본 앱으로 열기"·"Finder에서 보기"가 실제로 동작하고 실패하면 알림 한 줄이 뜸. `.sh`·`.command`·`.app`이나 실행 비트가 있는 파일은 기본 앱으로 열리지 않고 Finder에서 위치만 보임
- [ ] 프로젝트 밖으로 나가는 심볼릭 링크 파일은 "프로젝트 밖 파일은 열 수 없어요"로 거절됨
- [ ] 새 파일을 만든 Write가 생성물 탭에 보임(덮어쓴 파일은 안 보임). 파일을 지운 뒤 탭을 다시 열면 흐리게 남고 "지금은 없어요"가 붙음
- [ ] 작업 탭: 할 일 "N개 중 M개 완료", 서브에이전트 경과 시간이 1초마다 바뀜, 끝나면 접힘, 서브에이전트가 부른 서브에이전트가 한 단계 들여져 보임
- [ ] 이전 세션을 열면(`history`) diff·파일 표시·할 일이 다시 만들어짐

**비용**

- [ ] 상태 줄 `≈ $0.42 ▸`의 위치·hover 바탕과 툴팁("오늘 ≈ … · 잔액 ≈ …"), 눌렀을 때 비용 탭이 열림(접힌 패널이면 펼침)
- [ ] 턴이 끝날 때마다 상태 줄 세션 합계와 열린 비용 탭의 합계·턴 줄이 늚(인격 호출은 "인격 호출 N건 ≈ $" 줄로 묶임)
- [ ] 비용 탭의 세 줄·흐린 안내 줄·잔액 줄 간격, 좁은 폭(280px)에서 턴 줄의 시각·모델·토큰·금액이 잘리는 모양, "모델 N개"·"인격 호출 N건" 펼침과 들여쓰기, 어림한 줄의 hover 이유
- [ ] 시작 잔액 바꾸기: 입력칸 포커스, 틀린 값(음수·지수·소수 셋째 자리·$1,000,000 초과) 안내 색, 저장 비활성 모양, 저장 뒤 잔액·상태 줄 툴팁이 새 값으로 바뀜. 밝게·어둡게 모두
- [ ] 새 대화(⌘N·`/clear`)에서 상태 줄 금액이 `≈ $0.00 ▸`로 돌아감
- [ ] 비용 기록 파일 `<앱 설정 폴더>/usage/YYYY-MM.jsonl`에 턴·인격 호출 줄이 쌓이고, 터미널과 GUI를 함께 써도 한 번만 적힘

**SD 작업장과 배지**

- [ ] 서브에이전트를 부르면 초상화 아래에 작업장 띠가 나타나고 모두 끝나 2초가 지나면 사라짐
- [ ] 캐릭터 4종이 모양·색으로 구분되고 한 바퀴 넘으면 번호가 붙음. 머리 위 맡은 일 앞 16자가 잘리는 모양(펼친 패널 폭 200px 근처)과 이름표가 넘치지 않는지
- [ ] 흔들림(1.2초), 끝난 뒤 "다 했어요" 표정(눈이 웃는 모양)과 실패 ✕ 표정, 가로로 넘칠 때만 넘친 개수가 보임. 시스템 설정 "동작 줄이기"를 켜면 흔들림이 꺼짐
- [ ] 캐릭터를 누르면 작업 탭이 열리고 그 서브에이전트 줄이 펼쳐짐
- [ ] 다크 모드에서 캐릭터 색
- [ ] 인격 패널을 접은 동안 "서브에이전트 N명 일하는 중" 배지의 위치(초상화 아래, 위에 붙는 줄 안), 누르면 작업 탭만 열리고 초상화가 끌리거나 말풍선이 바뀌지 않음. 이때 작업장 띠는 보이지 않음

**떠 있는 초상화**

- [ ] 인격 패널을 접으면 초상화가 대화 영역 왼쪽 위(12px 안쪽)에 뜨고 대화를 스크롤해도 제자리에 있음
- [ ] 끌기: 창 밖까지 끌어도 대화 영역 안에서 멈추고, 입력창 아래로는 내려가지 않음. 끄는 동안 커서가 grabbing이고 글자 선택이 생기지 않음
- [ ] 자석 손맛: 귀퉁이·가장자리 가운데·입력창 바로 위 근처(24px)에서 살짝 끌리며 그 자리에 옅은 헤어라인 틀이 보이고, 놓으면 150ms 미끄러져 붙음. 가장자리 간격 12px(`SNAP_INSET`)과 끄는 중 반만 당김(`SNAP_PULL` 0.5)이 과하거나 약하지 않은지(상수 두 개만 바꾸면 됨). 붙는 자리 밖에서 놓으면 그 자리에 멈춤
- [ ] ⌥을 누른 채 끌면 끌림과 헤어라인이 없음
- [ ] 한 번 누르기는 약 0.25초 뒤 말풍선이 숨고 보임(그 지연이 거슬리지 않는지), 두 번 누르기는 말풍선 변화 없이 패널이 펼쳐짐. 끈 뒤 손을 떼도 말풍선이 바뀌지 않음
- [ ] 키보드: Tab으로 초상화에 포커스 → 화살표 16px, ⇧+화살표는 그 방향의 가장 가까운 붙는 자리, Enter·Space로 펼침
- [ ] 앱을 다시 켜거나 다른 창을 열어도 같은 쪽에 놓여 있고, 창을 줄이면 같은 쪽에 붙은 채 안으로 당겨짐. 저장된 위치가 없으면 왼쪽 위
- [ ] 권한·질문 카드가 뜨면 아래쪽에 있던 초상화가 카드 위로 바로 올라가고(미끄러지지 않음), 카드가 닫히면 원래 자리로 돌아옴. 입력창 위 경계가 어색하지 않음
- [ ] 밝게·어둡게 모두에서 붙는 자리 헤어라인이 보임

## spec 3b-2 사용자 확인 (이어받기·인수인계·이미지 입력)

자동 시험은 실제 Electron·실제 API를 쓰지 않았으므로 앱을 직접 띄워 확인한다. 개발판은 `npm run gui:dev`.

**이어가기**

- [ ] 같은 인격 이어받기: "요약 중"만 보이고 요약 글은 흐르지 않으며, 새 세션 맨 위에 "이전 대화 요약" 카드(접힘, 펼치면 전문)가 놓이고 인격은 첫 마디를 하지 않음
- [ ] 다른 인격 인수인계: 인수인계 글이 스트리밍으로 보이고, "○○에게 넘겼어요" 뒤 같은 창이 새 인격 대화로 바뀌어 "○○이 남긴 글" 카드와 첫 마디가 나옴. 이전 세션을 다시 열면 구분선이 남아 있음
- [ ] 이전 세션 "⋯ > 다른 인격과 이어가기": 그 세션이 열린 뒤 인수인계가 진행됨. 다른 창에 열린 인격은 고를 수 없음
- [ ] 다시 연 이어받은 세션에도 카드가 있고, 압축한 뒤에도 인격이 이어받은 내용을 앎. 요약 턴의 응답은 다시 열어도 보이지 않음
- [ ] 요약·인수인계 중에 도구가 실행되지 않음(실제 SDK에서 하네스 MCP 도구까지 막히는지 포함)
- [ ] 실패 시트: 요약·인수인계 중 Esc로 멈추면 시트가 뜨고, 다시 시도 / 이어받지 않고 새 세션 / 취소 세 선택지가 각각 맞게 동작함(취소면 지금 세션 그대로)

**이미지**

- [ ] 그림 붙여넣기(스크린샷)·끌어 놓기·📎로 칩(썸네일·이름)이 생기고, 보내면 말풍선에 썸네일이 보이며 인격이 그림 내용을 말함
- [ ] 그림이 아닌 파일은 경로 칩이 되고 경로가 메시지 끝에 붙음
- [ ] 6장째를 더하면 "그림은 한 번에 5장까지 보낼 수 있어요"
- [ ] 다시 연 세션에서 썸네일이 보이고, 저장 파일을 지우면 "그림을 찾을 수 없어요"
- [ ] 글 없이 그림만 보낸 입력도 사람 입력으로 처리됨: 인격 수치·훅이 평소처럼 반응함(실제 SDK `UserPromptSubmit`의 prompt)
- [ ] 실제 `nativeImage` 코덱: 1568px보다 큰 png·jpeg를 붙여넣거나 끌어 놓으면 줄어들어 보내짐
- [ ] gif·webp가 화면에서 png로 바뀌어 보내짐(gif는 첫 장면, 큰 것은 줄어듦)
- [ ] 세로로 찍은 JPEG 사진(EXIF 방향)이 누워서 저장·전달되지 않는지
- [ ] Finder에서 그림 파일을 복사해 붙여넣은 결과(그림이 붙는지, 파일 이름 글만 붙는지)
- [ ] 글과 그림이 함께 든 클립보드(표 복사)는 글이 붙음

## spec 3c-1 사용자 확인 (관리 창·설정)

자동 시험은 실제 Electron·실제 API·실제 키체인을 쓰지 않았으므로 앱을 직접 띄워 확인한다. 개발판은 `npm run gui:dev`.

**관리 창**

- [ ] ⌘,와 앱 메뉴 "관리…"로 열리고, 이미 열려 있으면 앞으로 옴. 시작 창·대화 창이 없어도 메뉴로 열림
- [ ] 사이드바의 마지막 화면과 창 크기가 닫았다 다시 열어도 유지됨
- [ ] 다른 창의 "키 등록"(시작 창의 키 오류 화면, 대화 창 비용 탭의 "설정" 링크)을 누르면 이미 열려 있는 관리 창의 화면이 그쪽으로 이동함
- [ ] 네 화면(연동과 키·일반·비용·단축키)이 시안과 맞음. 밝게·어둡게 모두

**키**

- [ ] 실제 키체인에 저장됨(따옴표·역슬래시가 든 값도 그대로). 바꾸기·지우기·연결 확인이 맞게 동작함. 기본 실행기의 stdin 경로(`security -i`)로 값이 넘어감
- [ ] API 키가 없는 시작 창의 "키 등록"으로 관리 창 › 연동과 키가 열리고, 저장하면 시작 창이 다시 시도해 넘어감
- [ ] 키 오류 화면에서도 관리 창의 모든 섹션이 동작함

**일반·언어**

- [ ] UI 언어를 English로 바꾸면 모든 창과 앱 메뉴가 바로 바뀜
- [ ] macOS 역할 메뉴 항목(앱 정보·숨기기·편집·창)의 문구가 UI 언어와 맞는지(Electron이 정하므로 다를 수 있음)
- [ ] 영어 화면에서 긴 문구가 넘치거나 잘리지 않는지

**비용**

- [ ] 가격표를 고치면 열린 비용 패널의 금액 표시가 반영되고, 새 턴의 금액이 고친 단가로 계산됨
- [ ] Admin 키가 없으면 동기화 칸이 비활성으로 보이고 비용 탭에 "Admin 키 필요" 안내가 보임
- [ ] (Admin 키가 있다면) 실제 동기화: 앱 키 ID가 자동으로 정해지거나 고를 수 있고, 비용 탭에 "확정 + ≈" 금액이 보임

**단축키**

- [ ] 단축키를 바꾸면 메뉴에 바로 반영됨. 겹침 줄의 취소 / 바꾸기가 동작하고, ⌘,가 관리 창을 엶
- [ ] 기록 중에 메뉴 단축키(⌘N 등)가 먼저 동작하지 않고, 기록을 끝내면 다시 동작함
- [ ] ⌘=와 ⇧⌘=가 확대로 동작하고 메뉴의 표시와 맞음

## spec 3c-2a 사용자 확인 (관리 창 · 하네스 › 룰북)

자동 시험은 실제 Electron·실제 메뉴·실제 파일 열기를 쓰지 않았으므로 앱을 직접 띄워 확인한다. 개발판은 `npm run gui:dev`.

**편집·저장**

- [ ] 관리 창 › 하네스 › 룰북에 `<앱 설정 폴더>/harness/AGENTS.md` 내용이 보이고, 비었으면 자리표시 글이 보임
- [ ] 고치면 "저장 안 됨", 저장 버튼을 누르면 "저장됨 · 다음 대화부터 적용"이고 파일이 바뀜. 새 대화(또는 열린 대화의 `/clear` 뒤)에 반영됨
- [ ] 미리보기가 대화 창과 같은 마크다운 모양(코드 블록·표·목록). 밝게·어둡게 모두
- [ ] ⌘S로 저장됨(룰북 화면이 보일 때만). 단축키 화면에서 어떤 메뉴 동작에 ⌘S를 주면 ⌘S는 그 메뉴 동작이 되고 룰북은 버튼으로만 저장됨
- [ ] 한글 입력 조합 중 ⌘S가 조합을 깨지 않는지

**충돌**

- [ ] 관리 창에서 고치는 동안 다른 편집기(또는 터미널 `/import`)로 같은 파일을 고친 뒤 저장하면 "다른 곳에서 바뀜" 시트. 덮어쓰기 / 다시 읽기(내 편집 버림) / 취소가 각각 맞게 동작함

**닫기 막기**

- [ ] 고친 채로 사이드바의 다른 항목을 누르면 저장 / 버리기 / 취소 시트. 저장이 충돌하면 옮기지 않고 충돌 시트가 뜸
- [ ] 고친 채로 창 닫기(빨간 버튼·⌘W)와 앱 종료(⌘Q)가 막히고 같은 시트가 뜸. 저장·버리기 뒤 창이 닫히고, ⌘Q였으면 앱이 끝남. 취소하면 그대로 남음
- [ ] 고친 채로 다른 창의 "키 등록"(관리 창 열기 요청)을 누르면 같은 시트를 거침
- [ ] 화면 다시 불러오기(개발판 ⌘R) 뒤에는 닫기·종료가 막히지 않음
- [ ] 고친 채로 화면을 멈추게 한 동안(개발판 DevTools 콘솔에서 `const t = Date.now(); while (Date.now() - t < 15000) {}`) 창 닫기·⌘Q가 몇 초 안에 통과함(멈춘 채 붙잡히지 않음)
- [ ] 같은 멈춤이 풀린 뒤(화면이 다시 응답) ⌘W·⌘Q를 누르면 다시 저장 / 버리기 / 취소 시트가 뜸(편집이 조용히 사라지지 않음)
- [ ] 고치지 않은 채 ⌘Q를 눌러 대화 창을 닫는 동안 관리 창 편집칸이 읽기 전용이 됨

**읽는 파일**

- [ ] 프로젝트 고르기에 최근 프로젝트가 최근순으로 보이고, 기본은 가장 최근. 목록이 대화가 실제로 읽는 순서(전역 → 루트의 `AGENTS.md` → `CLAUDE.md` → `.claude/CLAUDE.md`)와 맞음. 일반 화면의 룰북 이름 설정을 바꾸면 목록이 따라감
- [ ] 최근 프로젝트가 없으면 "최근 프로젝트 없음"과 전역 한 줄만
- [ ] 열기가 기본 앱(마크다운 편집기)으로 파일을 엶. 전역 룰북 파일이 아직 없으면 "열지 못함"
- [ ] 프로젝트 루트에 `AGENTS.md -> tools/run.command` 심볼릭 링크를 두면 목록에는 보이지만 열기가 터미널에서 실행하지 않고 Finder에서 `run.command` 위치만 보임. 실행 비트가 있는 `.md`도 Finder 위치만, `.txt`를 가리키는 링크는 "열지 못함"

## spec 3c-2b 사용자 확인 (관리 창 · 하네스 › 스킬)

자동 시험은 실제 Electron·실제 휴지통·실제 Finder를 쓰지 않았으므로 앱을 직접 띄워 확인한다. 개발판은 `npm run gui:dev`.

**목록·켜기와 끄기**

- [ ] 앱·플러그인·프로젝트 묶음에 대화가 읽는 스킬이 보이고, 같은 이름이 겹치면 뒤의 것에 "가려짐"
- [ ] 스위치로 끈 스킬이 새 대화(또는 `/clear` 뒤)의 스킬 목록에서 빠지고, 켜면 돌아옴. 플러그인 스킬도 같음
- [ ] 프로젝트를 바꾸면 그 프로젝트의 스킬로 바뀌고, 신뢰하지 않은 프로젝트는 "신뢰 안 함 · 스킬 읽지 않음"
- [ ] 밝게·어둡게 모두에서 스위치의 켜짐·꺼짐이 구별됨

**만들기**

- [ ] 새 스킬에 이름과 따옴표·콜론이 든 설명을 넣어 만들면 바로 상세로 가고, 목록의 설명이 그대로임
- [ ] 대문자·공백이 든 이름은 "소문자·숫자·하이픈만", 있는 이름은 "같은 이름 있음"

**편집**

- [ ] `SKILL.md` 미리보기에 앞머리가 보이지 않음. `.md`가 아닌 파일에는 미리보기가 없음
- [ ] 실행 권한이 있는 스크립트를 고쳐 저장해도 `ls -l`의 실행 비트가 그대로임
- [ ] 고친 채로 다른 파일 고르기·← 스킬·사이드바·창 닫기를 하면 저장 / 버리기 / 취소 시트. 버린 뒤 새 파일에 옛 글이 남지 않음
- [ ] 다른 편집기로 같은 파일을 고친 뒤 저장하면 "다른 곳에서 바뀜" 시트. 파일을 지운 뒤 저장해도 같은 시트이고 덮어쓰면 다시 생김
- [ ] 플러그인·프로젝트 스킬은 "읽기 전용"이고 저장·지우기가 없음
- [ ] 폴더 열기가 Finder에서 스킬 폴더 위치를 보임

**지우기**

- [ ] 지우기 → "휴지통으로 이동" 뒤 폴더가 macOS 휴지통에 있고(되돌려 놓기 가능) 목록에서 빠짐
- [ ] 링크로 둔 스킬 폴더를 지우면 링크만 휴지통으로 옮겨지고 가리키던 원본 폴더는 그대로임
- [ ] 가져온 스킬을 지운 뒤 앱을 다시 열어도 "가져올 설정 N개" 배지와 `/import`가 그 스킬을 다시 묻지 않음. 소스의 스킬을 고치면 새 항목으로 물음

**창 확인**

- [ ] 관리 창의 연동과 키·일반·비용·단축키 저장이 전과 같이 동작함. 시작 창의 "키 등록"과 비용 탭의 시작 잔액 바꾸기도 동작함
