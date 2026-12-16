# 하네스 저장소와 가져오기 Implementation Plan

> **agentic worker에게:** REQUIRED SUB-SKILL: 이 plan을 task 단위로 구현하려면 suberpower:subagent-driven-development(권장) 또는 suberpower:executing-plans를 사용하세요. Step은 추적을 위해 checkbox(`- [ ]`) 문법을 사용합니다.

**Goal:** 하네스 설정을 앱 설정 폴더의 `harness/`로 옮기고, 하네스가 룰북·스킬·MCP·사용자 훅·권한 규칙을 직접 읽어 판단하며, 다른 CLI 설정은 가져오기로만 받게 한다.

**Architecture:** `src/harness/store/`가 파일을 읽고 쓰고, `src/harness/config/`가 연결마다 구성을 해석해 `RunnerConfig`·훅 처리기·권한 규칙을 만든다. 권한 규칙(`src/harness/permissionRules/`)과 사용자 훅 실행(`src/harness/userHooks/`)은 하네스 코드이고 실행기는 그 결과만 받는다. 가져오기(`src/harness/import/`)는 소스 어댑터 계약 하나에 CLI별 어댑터를 붙이고, 터미널 화면은 질문 창과 `/import`·`/permissions`·`/trust` 명령으로 쓴다.

**Tech Stack:** TypeScript(ESM, Node), vitest, `@anthropic-ai/claude-agent-sdk`(실행기 안에서만), `node:child_process`(훅 실행), `node:crypto`(지문).

**Spec:** `docs/suberpowers/specs/2026-12-16-harness-store-import-design.md` (이하 spec). spec 1: `docs/suberpowers/specs/2026-12-15-harness-boundary-design.md`.

## Global Constraints

- SDK import는 `src/runner/claudeSdk/` 아래에만. `src/harness/**`는 persona·agent SDK·MCP SDK를 import하지 않는다(경계 테스트 `test/boundary.test.ts`가 전이적으로 검사).
- `any` 금지. `unknown`에서 좁힌다(`src/harness/guards.ts`의 `isRecord`).
- TDD: 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다.
- 자동 테스트에서 실제 API, 실제 `~/.claude`·`~/.codex`·`~/.gemini` 등을 쓰지 않는다. 임시 폴더(`mkdtemp`)와 주입한 홈 경로를 쓴다.
- API 키를 출력하거나 파일·로그에 남기지 않는다. 훅 프로세스 환경에 `ANTHROPIC_API_KEY`를 넣지 않는다(하네스 프로세스 환경에 없으므로 그대로 물려주면 된다. 새로 더하지 않는다).
- 소스 어댑터는 소스 파일에 쓰지 않는다. 앱은 다른 CLI 설정 파일에 쓰지 않는다.
- 사용자에게 보이는 문구는 한국어. 앱 이름(claud3)에 기대는 새 문구를 만들지 않는다("앱", "앱 설정 폴더").
- 하네스 파일 쓰기는 tmp에 쓰고 rename, 실패하면 tmp를 지운다. 같은 파일 쓰기는 `withFileLock`(`src/harness/fileLock.ts`)으로 잠근다.
- 깨진 하네스 파일은 그 파일만 빈 값으로 보고 경고 한 번, 파일은 그 자리에 둔다.
- 권한 판단은 spec 5절 판단 순서 표 그대로. deny > ask > allow.
- 훅 규약 값은 spec 6절 그대로(기본 타임아웃 600초, `UserPromptSubmit` 30초, `SessionEnd` 합계 1.5초·항목 최대 60초, 출력 10,000자 자름).
- `npm run typecheck`(테스트 포함)와 `npx vitest run`이 매 task 끝에 통과한다.
- commit 끝에 두 줄: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` / `Claude-Session: https://claude.ai/code/session_01KrC1eUZub3BS4szunhHKWX`.

## Review Focus

1. 플러그인 훅 명령 안의 `${CLAUDE_PLUGIN_ROOT}`가 따옴표·공백이 있는 경로로 바뀔 때 — 복사본 경로에 공백이 있어도 훅이 실행되어야 한다(Task 9 테스트: 공백 든 configDir).
2. 훅 스크립트가 stdin을 읽지 않고 바로 끝나거나 stdout을 대량으로 쓸 때 — EPIPE로 하네스가 죽지 않고, 출력은 10,000자에서 잘린다(Task 6 테스트).
3. Bash 복합 명령에 따옴표 안의 `&&`·`;`가 있을 때(`echo "a && b"`) — 따옴표 안은 나누지 않는다(Task 2 테스트).
4. 첫 실행에서 사용자가 `/import` 질문 창을 Esc로 닫을 때 — 빈 하네스로 연결하고 안내 줄 한 번, 다음 실행에서 다시 첫 실행으로 보지 않는다(`sources.json`을 빈 객체로 만든다)(Task 13 테스트).
5. 같은 프로젝트를 두 창이 동시에 처음 열어 둘 다 신뢰 질문을 저장할 때 — 잠금으로 직렬화되고 나중 답이 남되 파일이 깨지지 않는다(Task 1 테스트).

---

### Task 0: probe

**Files:**
- Modify: `docs/suberpowers/notes/probe-results.md`(새 절 "하네스 저장소 probe (2026-12-16)")
- 스크립트는 scratchpad에만. 저장소에 넣지 않는다.

- [ ] **Step 1:** scratchpad에 SDK(저장소의 `node_modules`를 쓰도록 `--prefix` 또는 상대 import)와 `claude-haiku-5-5`로 spec 10절 1~5와 아래 6을 확인하는 버릴 스크립트를 쓴다. 키는 `src/auth.ts`의 `readApiKey()`로 읽어 `env`로만 넘긴다.
  6. `PreCompact` 훅 출력으로 압축 지시를 넘길 수 있는가(SDK `PreCompact` 출력 필드).
- [ ] **Step 2:** 실행하고 결과를 표(항목, 한 일, 관찰, 결론)로 probe-results에 적는다. 비용 합계를 적는다.
- [ ] **Step 3:** 판정. 1번에서 `settingSources: []`에도 엔진 기본 플러그인(`cc-plugin-agents-md`)이 룰북을 읽고 끄는 옵션이 없으면 **멈추고 사용자에게 묻는다**(spec 7절). 3번에서 `permissionDecision: "allow"`/`"ask"`가 지켜지지 않으면 Task 8의 6단계 연결을 `canUseTool`로 옮기는 대안을 ledger에 결정으로 적는다. 6번이 안 되면 `PreCompact`의 일반 stdout은 버리고 경고 한 번(Task 6).
- [ ] **Step 4:** Commit `docs: 하네스 저장소 probe 결과`.

### Task 1: 하네스 저장소

**Files:**
- Create: `src/harness/store/paths.ts`, `src/harness/store/jsonFile.ts`, `src/harness/store/types.ts`, `src/harness/store/store.ts`
- Test: `test/harness-store.test.ts`

**Interfaces:**
- Produces:
  - `harnessPaths(configDir: string): HarnessPaths` — `{ root, rulebook, rulesDir, importsDir, skillsDir, mcp, hooks, permissions, sources, vendorDir, pluginDataDir, projectsDir }`(spec 2절 경로).
  - `readJsonFile<T>(path, validate: (value: unknown) => { value: T; warnings: string[] } | undefined, empty: T): Promise<{ value: T; warnings: string[] }>` — 없으면 `empty`, 깨짐·검증 실패면 `empty` + 경고 `"<파일 이름>을 읽지 못해 비어 있는 것으로 봅니다: <이유>"`.
  - `writeFileAtomic(path: string, text: string): Promise<void>` — `<path>.tmp-<임의 8자>`, 실패 때 tmp 삭제.
  - 타입: `McpFile = { mcpServers: Record<string, McpServerSpec> }`, `HooksFile = { hooks: Partial<Record<HookEventName, HookMatcherGroup[]>> }`, `HookMatcherGroup = { matcher?: string; hooks: HookCommandSpec[] }`, `HookCommandSpec = { type: "command"; command: string; args?: string[]; timeout?: number; onFailure?: "continue" | "block"; async?: boolean }`, `RuleLists = { allow: string[]; ask: string[]; deny: string[] }`, `PermissionsFile = RuleLists & { newProjects: "ask" | "apply" }`, `SourceRecord = { kind: ItemKind; name: string; source: string; sourcePath: string; importedFingerprint: string; appFingerprint: string; disabled?: boolean; ignored?: { fingerprint: string } }`, `SourcesFile = { items: Record<string, SourceRecord> }`(키 `"<source>:<item id>"`), `ProjectSettings = { trusted: boolean | null; applyGlobal: boolean | null; permissions: RuleLists }`. `HookEventName`은 spec 6절의 12개 이벤트 이름 문자열.
  - `createHarnessStore({ configDir, onWarning }): HarnessStore` — `readMcp/readHooks/readPermissions/readSources/readProject(cwd)`, `readRulebook(): Promise<string>`, 각각의 `write…`·`updateProject(cwd, (prev) => next)`·`updateSources((prev) => next)`(잠금 안에서 디스크를 다시 읽고 바꿔 씀). `isEmpty(): Promise<boolean>`(룰북 비었고 skills·mcp·hooks 비었고 `sources.json` 없음).
  - 경고는 파일마다 한 번(같은 store 인스턴스에서).
  - `projectKey`는 `src/harness/record/types.ts`의 것을 쓴다.

- [ ] **Step 1: 실패하는 테스트 작성** — 없음→빈 값; 깨진 JSON→빈 값·경고 1회·파일 그대로; 검증 실패(`hooks`가 배열 아님)→빈 값·경고; `writeFileAtomic`이 rename 실패를 흉내 내면(쓰기 대상이 디렉터리) tmp가 남지 않음; `updateProject` 두 개를 `Promise.all`로 돌려도 JSON이 깨지지 않고 둘 중 하나의 결과가 남음(Review Focus 5); `isEmpty` 참·거짓; 공백 든 configDir.
- [ ] **Step 2:** `npx vitest run test/harness-store.test.ts` → FAIL.
- [ ] **Step 3:** 구현. 검증 함수는 파일별로 `types.ts`에 둔다(`unknown` 좁히기, 모르는 키는 버림, 잘못된 항목은 그 항목만 버리고 경고).
- [ ] **Step 4:** 테스트 PASS, `npm run typecheck`.
- [ ] **Step 5:** Commit `feat: 하네스 저장소 읽기·쓰기`.

### Task 2: 권한 규칙 문법과 맞춰 보기

**Files:**
- Create: `src/harness/permissionRules/parse.ts`, `src/harness/permissionRules/bash.ts`, `src/harness/permissionRules/paths.ts`, `src/harness/permissionRules/match.ts`
- Test: `test/permission-rules-match.test.ts`

**Interfaces:**
- Produces:
  - `parseRule(text: string): ParsedRule | { invalid: string }` — `ParsedRule = { tool: string; specifier?: string }`. 이름 규칙: 도구 이름은 `[A-Za-z_][A-Za-z0-9_]*` 또는 `mcp__…`.
  - `splitBashCommand(command: string): string[] | undefined` — spec 5절 구분자로 나눔, 따옴표·`$( )`·백틱 안은 나누지 않음, 끝이 빈 하위 명령이면 `undefined`.
  - `stripWrappers(command: string, forAllow: boolean): string` — spec 5절 래퍼 목록. 환경 변수 대입은 deny·ask에서 전부, allow에서는 `LANG`·`LC_ALL`·`TZ`·`NODE_ENV`·`CI`·`FORCE_COLOR`·`NO_COLOR`만 벗긴다.
  - `matchBashPattern(pattern: string, command: string): boolean` — `:*`는 ` *`로 바꿔 처리, `*`는 모든 글자, 끝 ` *`는 인자 없는 명령과도 맞음.
  - `matchPathPattern(pattern: string, absPath: string, ctx: { projectRoot: string; homeDir: string; kind: "allow" | "ask" | "deny" }): boolean` — gitignore 의미(`//`, `~/`, `/`·상대는 프로젝트 루트, 슬래시 없는 이름은 모든 깊이, deny·ask의 상대 패턴은 모든 깊이).
  - `ruleMatches(rule: ParsedRule, call: ToolCallView, kind: "allow" | "ask" | "deny", ctx): boolean` — `ToolCallView = { toolName: string; input: Record<string, unknown> }`. Bash 복합 명령 처리(deny·ask: 하위 하나라도, allow: 전부)는 여기서. Read 규칙은 Read·Grep·Glob, Edit 규칙은 Edit·Write·NotebookEdit, Read deny는 편집 도구 같은 경로도. 경로 입력 필드: `file_path`, `notebook_path`, `path`(Grep·Glob, 없으면 cwd). WebFetch는 `url`의 호스트, MCP는 `mcp__<서버>`·`mcp__<서버>__*`·`mcp__<서버>__<도구>`.
  - `collectRules(lists: RuleLists[]): CollectedRules` — `CollectedRules = { allow: ParsedRule[]; ask: ParsedRule[]; deny: ParsedRule[]; invalid: string[] }`(각 `ParsedRule`에 원문 `text`도 둔다).
  - `RuleContext = { projectRoot: string; homeDir: string; cwd: string }` — 위 함수들의 `ctx`.

- [ ] **Step 1: 실패하는 테스트 작성** — 표 기반(`it.each`): `Bash(npm test *)`와 `Bash(npm test:*)`가 `npm test`·`npm test -- foo`와 맞고 `npm testx`와 안 맞음; `Bash(ls *)`가 `lsof`와 안 맞음; `Bash(git * main)`; `echo "a && b"`는 한 명령(Review Focus 3); `git add . && git commit -m x`를 allow `Bash(git add *)` 하나로는 허용 안 함, 둘 다 있으면 허용; deny `Bash(rm *)`가 `ls && rm x`에 맞음; `timeout 5 rm x`가 deny `Bash(rm *)`에 맞음; `FOO=1 rm x`가 deny에 맞고 allow `Bash(rm *)`에는 안 맞음; `npm test &&`는 allow 불가; `Edit(src/**)` allow가 `<root>/src/a.ts` 맞고 `<root>/x/src/a.ts` 안 맞음; deny `Read(secrets/**)`가 `<root>/a/secrets/k` 맞음; `Read(.env)`가 `<root>/a/.env` 맞음; `Read(//etc/hosts)`, `Read(~/x)`; Read deny가 Write 같은 경로를 막음; `Edit` 규칙이 `NotebookEdit`(`notebook_path`)에 맞음; `WebFetch(domain:*.x.com)`이 `a.b.x.com` 맞고 `x.com` 안 맞음; `mcp__figma`·`mcp__figma__*`가 `mcp__figma__get` 맞음; `Bash(` 같은 깨진 규칙은 `invalid`.
- [ ] **Step 2:** FAIL 확인.
- [ ] **Step 3:** 구현. glob은 직접 짠다(`**`, `*`, `?`만). 새 의존성은 더하지 않는다.
- [ ] **Step 4:** PASS, typecheck.
- [ ] **Step 5:** Commit `feat: 권한 규칙 문법과 맞춰 보기`.

### Task 3: bypass 권한 모드

**Files:**
- Modify: `src/harness/events.ts:6`(`PermissionMode`에 `"bypass"`), `src/permissionModes.ts`, `src/main.ts`(`--permission-mode` 파싱), `src/userConfig.ts`, `src/runner/claudeSdk/runner.ts`(bypass는 SDK `default`로), `src/ui/ink/StatusBar.tsx`, `src/ui/plain.ts`(상태 줄), `src/commands.ts`(`/mode` 문구·`HELP_TEXT`)
- Test: `test/permissionModes.test.ts`, `test/runner-claudeSdk-runner.test.ts`, 상태 줄 테스트 파일(있는 것에 더함)

**Interfaces:**
- Produces: `PERMISSION_MODES`에 `"bypass"` 포함(선택 가능), `CYCLE_PERMISSION_MODES = ["default", "acceptEdits", "plan", "auto"]`(`nextPermissionMode`가 이것만 돈다. 지금 모드가 bypass면 `default`로), 설명 `"bypass: 거절·묻기 규칙과 훅만 지키고 나머지는 묻지 않고 허용"`. 상태 줄 모드 표시는 bypass면 경고색(빨강)으로.

- [ ] **Step 1:** 테스트: `parsePermissionMode("bypass")`, Shift+Tab 순환에 bypass 없음, bypass에서 순환하면 default, CLI `--permission-mode bypass`, 앱 설정 `permissionMode: "bypass"`, SDK 실행기가 bypass일 때 SDK `permissionMode: "default"`로 연다.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: bypass 권한 모드`.

### Task 4: 권한 판단 순서와 항상 허용

**Files:**
- Create: `src/harness/permissionRules/decide.ts`, `src/harness/permissionRules/alwaysAllow.ts`
- Modify: `src/harness/permissions.ts`(게이트 다시 쓰기), `src/harness/prompts.ts`(`PermissionRequest`에 `alwaysAllow?: { label: string }`), `src/ui/plain.ts`·`src/ui/ink/PermissionDialog.tsx`(문구를 요청에서 받기, `alwaysAllowLabel` 삭제), `src/commands.ts:128`(도움말 줄)
- Test: `test/permission-rules-decide.test.ts`, `test/permission-always-allow.test.ts`, `test/harness-permissions.test.ts`(있는 것 고침)

**Interfaces:**
- Consumes: Task 2 `ruleMatches`, `collectRules`, `splitBashCommand`, `stripWrappers`; Task 3 `PermissionMode`.
- Produces:
  - `decideByRules(call: ToolCallView, rules: CollectedRules, ctx): "deny" | "ask" | "allow" | undefined` — 3·4·5단계.
  - `preToolUseDecision(call, { mode, rules, ctx }): HookOutcome` — 1단계(계획 모드 막기는 지금 `planModeHooks`가 하므로 여기서는 하네스 도구 허용만), 3~5단계, bypass면 6단계 허용. deny는 `{ permissionDecision: "deny", block: { reason: "권한 규칙이 막았습니다: <규칙>" } }`, ask는 `{ permissionDecision: "ask" }`, allow는 `{ permissionDecision: "allow" }`, 결정 없음은 `{}`.
  - `buildAlwaysAllow(call, ctx: { projectRoot; scope: "global" | "project"; existingAllow: ParsedRule[] }): { rules: string[]; label: string } | undefined` — spec 5절 항상 허용 표. 하위 명령 접두어 도구 목록 `["git","npm","pnpm","yarn","bun","npx","docker","kubectl","cargo","go","gh"]`. 복합 명령 하위 6개 이상이면 `undefined`. label 앞에 `"모든 프로젝트에서 "`/`"이 프로젝트에서 "`.
  - `createPermissionGate({ mode, prompter, rules: () => CollectedRules, ctx: () => RuleContext, scope: () => "global" | "project", saveAllow: (rules: string[], scope) => Promise<void>, permissionRequestHook: (call) => Promise<"allow" | "deny" | undefined>, notify: () => void })` — `decide(request)`: 1단계 계획 모드 거절, 규칙 deny면 거절, ask 규칙이 맞으면 6·7단계를 건너뛰고 8단계, 아니면 6단계(`acceptEdits`면 프로젝트 안 편집 도구 허용, `bypass`면 허용) → 7단계 훅 → `notify()` 후 8단계 카드. 카드에 `alwaysAllow`를 넘기고 `"always"`면 `saveAllow`. 저장 실패는 이번 호출은 허용하고 경고.

- [ ] **Step 1:** 테스트(표 기반): 판단 순서 1~8 각 단계에서 멈춤; ask 규칙은 bypass·acceptEdits에서도 카드; deny가 bypass를 이김; `PermissionRequest` 훅 allow면 카드 없이 허용이고 `saveAllow` 안 불림; 항상 허용 규칙·문구 표(`npm test -- x`→`Bash(npm test *)`·"`npm test`로 시작하는 명령", `ls -la`→`Bash(ls *)`, `git add . && git commit -m x`→두 규칙, 하위 6개→undefined, 프로젝트 안 `src/a/b.ts` Edit→`Edit(src/a/**)`, 밖 파일→`Edit(//abs)`, WebFetch→`WebFetch(domain:host)`, `mcp__x__y`→`mcp__x__y`), scope 문구.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. 기존 "세션 동안만 기억" 코드는 지운다. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: 권한 판단 순서와 항상 허용 규칙`.

### Task 5: 훅 지점·결과 넓히기

**Files:**
- Modify: `src/harness/hooks.ts`, `src/runner/claudeSdk/hooks.ts`, `src/harness/runner.ts`(`RunnerSession.transcriptPath(): string | undefined`), `src/runner/claudeSdk/runner.ts`, `src/harness/session.ts`
- Test: `test/harness-hooks.test.ts`, `test/runner-claudeSdk-hooks.test.ts`, `test/harness-session.test.ts`

**Interfaces:**
- Produces:
  - `HookPoint`에 `"Notification" | "PermissionRequest" | "StopFailure"`.
  - `HookInput` 공통에 `permissionMode: PermissionMode`, `transcriptPath?: string`, `harnessTranscriptPath?: string`; `Stop`·`SubagentStop`에 `stopHookActive: boolean; lastAssistantMessage?: string`; `SubagentStop`에 `agentType?: string`; `SessionStart`에 `model?: string`; `PreCompact`에 `customInstructions: string | null`; 새 지점: `{ point: "Notification"; message: string; notificationType: "permission_prompt" | "idle_prompt" }`, `{ point: "PermissionRequest"; toolName; toolInput }`, `{ point: "StopFailure"; error: string; errorDetails?: string }`.
  - `HookOutcome`에 `permissionDecision?: "allow" | "ask" | "deny"`, `updatedInput?: Record<string, unknown>`, `stop?: { reason: string }`, `systemMessage?: string`, `permissionRequest?: { behavior: "allow" | "deny"; updatedInput?; message? }`, `compactInstructions?: string`.
  - 분배기 합치기: block·deny → deny, 그다음 ask, 그다음 allow; `updatedInput`·`permissionRequest`는 마지막 것; `additionalContext`·`systemMessage`·`compactInstructions`는 줄바꿈으로 이음; `stop`은 첫 것.
  - `HookHandler.timeoutMs`는 getter여도 된다(분배기는 `timeoutMs(point)`를 부를 때마다 읽는다).
  - SDK 쪽: `permissionDecision`·`updatedInput`·`continue: false`(stop)·`systemMessage`를 SDK 출력으로 옮김. SDK `Stop`·`SubagentStop` 입력의 `stop_hook_active`·`last_assistant_message`(없으면 하네스가 기록한 마지막 본 대화 글)를 넣는다. `PreCompact`의 `compactInstructions`는 Task 0 결과대로.
  - 하네스 세션: `ask_user`·권한 카드를 띄우기 직전 `Notification(permission_prompt)`, 턴이 끝나 입력을 기다릴 때 `Notification(idle_prompt)`, 턴 결과가 오류면 `StopFailure`(`error`는 `"unknown"`, `errorDetails`는 오류 문구). 세 지점은 결과를 쓰지 않고(막기 없음) 기다리지도 않는다(`void`, 예외는 분배기가 격리). `systemMessage`는 `notice` 이벤트(새 `HarnessEvent` `{ type: "notice"; text: string }`)로 화면에 낸다.
  - 훅 입력의 `transcriptPath`는 `runnerSession.transcriptPath()`, `harnessTranscriptPath`는 기록 파일 경로(`RecordStore`에 `pathOf(sessionId, cwd): string`을 더함).

- [ ] **Step 1:** 테스트: 분배기 합치기 표; SDK 출력 변환(allow/ask/deny, updatedInput, continue false, systemMessage); 세션이 카드 전에 Notification을 부름; 오류 턴에서 StopFailure; Stop 입력에 stopHookActive·lastAssistantMessage; `notice` 이벤트가 plain·Ink 화면에 한 줄로 그려짐.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: 훅 지점 12개와 결과 필드 넓히기`.

### Task 6: 사용자 훅 실행기

**Files:**
- Create: `src/harness/userHooks/spawn.ts`, `src/harness/userHooks/output.ts`, `src/harness/userHooks/handlers.ts`
- Test: `test/user-hooks-output.test.ts`, `test/user-hooks-run.test.ts`(셸 스크립트 고정 파일을 임시 폴더에 씀)

**Interfaces:**
- Consumes: Task 1 `HooksFile`·`HookCommandSpec`, Task 5 `HookInput`·`HookOutcome`·`HookHandlers`.
- Produces:
  - `toHookStdin(input: HookInput): Record<string, unknown>` — spec 6절 입력 표의 snake_case 필드. `permissionMode` `bypass` → `"bypassPermissions"`.
  - `interpretHookResult(point: HookPoint, result: { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }, spec: HookCommandSpec): { outcome: HookOutcome; warning?: string }` — spec 6절 출력 해석(종료 코드별 이벤트 표, JSON 필드, 10,000자 자름, 모르는 필드 경고 문구 `"훅 출력의 <필드>는 아직 지원하지 않아 무시했습니다"`는 필드마다 한 번).
  - `runHookCommand(spec: HookCommandSpec, stdin: string, opts: { cwd: string; env: Record<string, string | undefined>; timeoutMs: number; signal: AbortSignal }): Promise<{ exitCode; stdout; stderr; timedOut }>` — `args`가 있으면 셸 없이, 없으면 `sh -c`. stdin EPIPE는 무시(Review Focus 2). 타임아웃·abort면 SIGTERM 후 1초 뒤 SIGKILL.
  - `createUserHookHandlers(source: () => UserHookSet, deps: { onWarning }): HookHandlers` — `UserHookSet = { groups: Partial<Record<HookPoint, ResolvedHookGroup[]>>; env: (group) => Record<string, string | undefined> }`, `ResolvedHookGroup = { matcher?: string; hooks: HookCommandSpec[]; origin: "app" | "plugin" | "project"; pluginRoot?: string; pluginData?: string }`. 12개 지점 모두에 처리기를 등록하고, 실행 때 `source()`를 읽는다(연결마다 바뀜). matcher 대상은 spec 6절. 맞는 훅을 병렬 실행하고 결과를 Task 5 규칙으로 합친다. `timeoutMs` getter는 그 지점 훅의 최대값(초×1000, 기본 600초·`UserPromptSubmit` 30초, `SessionEnd`는 1.5초 또는 항목 최대 60초)에 1초를 더한 값. `async: true`는 기다리지 않고 결과를 버린다.
  - 환경: `process.env` + `CLAUDE_PROJECT_DIR` + 플러그인이면 `CLAUDE_PLUGIN_ROOT`·`CLAUDE_PLUGIN_DATA`.

- [ ] **Step 1:** 출력 해석 표 테스트(모든 이벤트×종료 코드 0·2·1, `onFailure: "block"`, JSON `continue:false`, `decision:"block"`, `PreToolUse` `permissionDecision`·`updatedInput`·`defer`, `PermissionRequest` `decision.behavior`, `UserPromptSubmit`·`SessionStart` 일반 stdout→맥락, 그 밖 일반 stdout 버림, 10,000자, 모르는 필드 경고) + 실행 테스트(stdin JSON 전달 확인 스크립트, 종료 코드 2와 stderr, 타임아웃 1초 설정으로 sleep 스크립트, stdin 안 읽고 끝나는 스크립트, 20만 자 출력, matcher `Bash|Edit`, 병렬 두 훅의 맥락 이어 붙임, 환경 변수 세 개, `args` 실행, `async`).
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: 사용자 훅 실행기(Claude Code 규약)`.

### Task 7: 구성 해석과 `use_skill`

**Files:**
- Create: `src/harness/config/rulebook.ts`, `src/harness/config/skills.ts`, `src/harness/config/resolve.ts`, `src/harness/config/subdirRulebook.ts`, `src/harness/tools/useSkill.ts`(또는 `src/harness/tools.ts`에 `createUseSkillTool` 추가)
- Modify: `src/userConfig.ts`(`rulebookNames?: string[]`, 기본 `["AGENTS.md", "CLAUDE.md"]`)
- Test: `test/harness-config-rulebook.test.ts`, `test/harness-config-skills.test.ts`, `test/harness-config-resolve.test.ts`

**Interfaces:**
- Consumes: Task 1 store, Task 2 `collectRules`, Task 6 `ResolvedHookGroup`.
- Produces:
  - `findProjectRoot(cwd: string): Promise<string>` — 위로 올라가 `.git`(파일 또는 폴더)이 있는 첫 디렉터리, 없으면 cwd.
  - `readRulebookChain({ globalRulebook, projectRoot, cwd, names }): Promise<{ text: string; files: string[] }>` — spec 3절 순서, `.claude/CLAUDE.md` 포함, 파일마다 `## <경로>` 머리 없이 본문을 빈 줄로 이음(파일 경로 목록은 `files`로).
  - `expandImports(text: string, baseDir: string, homeDir: string, depth?: number): Promise<string>` — `@경로` 줄(줄 시작 또는 공백 뒤 `@` + 경로), 코드 블록 안 제외, 깊이 5, 없는 파일은 그대로.
  - `discoverSkills(dirs: { dir: string; origin: string }[]): Promise<SkillInfo[]>` — `SkillInfo = { name; description; dir; origin }`. `SKILL.md` 앞머리(`---` 사이 `name:`·`description:`), name 없으면 폴더 이름. 앞 출처 우선, 진 것은 경고.
  - `createUseSkillTool(skills: () => SkillInfo[]): HarnessTool` — 이름 `use_skill`, 입력 `{ name: string }`, 결과 `"# <name>\n폴더: <dir>\n\n<SKILL.md 본문>"`, 모르는 이름이면 `isError`와 `"그런 스킬이 없습니다. 있는 스킬: a, b"`.
  - `skillsSection(skills: SkillInfo[]): string` — `"## 스킬\n스킬이 할 일과 맞으면 use_skill로 불러 그 지시를 따른다.\n- <name> — <description>"`(없으면 빈 문자열).
  - `resolveHarnessConfig({ store, cwd, homeDir, userConfig, onWarning }): Promise<ResolvedHarnessConfig>` — `{ projectRoot; rulebook: { text; files }; skills: SkillInfo[]; mcpServers: Record<string, McpServerSpec>; hooks: UserHookSet; rules: { lists: RuleLists[]; collected: CollectedRules }; trusted: boolean; applyGlobal: boolean; scope: "global" | "project" }`. spec 3절 표의 출처·순서·신뢰·`disabled`·이름 충돌. 플러그인 항목은 `sources.json`의 `kind: "plugin"` 기록과 `vendor/` 폴더에서 읽는다(훅: `hooks/hooks.json` 또는 `.claude-plugin/plugin.json`의 `hooks`, MCP: `.mcp.json` 또는 `plugin.json`의 `mcpServers`, 서버 이름 `plugin_<플러그인>_<서버>`). `applyGlobal`·`trusted`가 `null`이면 각각 참·거짓으로 본다(질문은 Task 13).
  - `createSubdirRulebookHandler({ projectRoot, cwd, names, homeDir }): HookHandlers & { reset(): void }` — `PostToolUse`에서 spec 3절대로 아직 넣지 않은 하위 디렉터리 룰북을 `additionalContext`로. 문구 머리 `"이 디렉터리의 지침(<상대 경로>):"`.

- [ ] **Step 1:** 테스트: 룰북 순서(전역→루트→중간→cwd, AGENTS.md 다음 CLAUDE.md, `.claude/CLAUDE.md`), `rulebookNames: ["AGENTS.md"]`, `@` 펼치기(상대·`~/`·깊이 6은 안 펼침·코드 블록 제외·없는 파일), 스킬 앞머리·이름 충돌 경고, 신뢰 거짓이면 프로젝트 MCP·훅·스킬·규칙 제외하지만 룰북은 포함, `applyGlobal` 거짓이면 전역 규칙 제외, `disabled` 제외, 플러그인 서버 이름, 하위 디렉터리 룰북을 한 번만 더하고 `reset` 뒤 다시.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: 하네스 구성 해석과 use_skill`.

### Task 8: 실행기·세션 연결

**Files:**
- Modify: `src/harness/runner.ts`(`loadExternalSettings` 삭제), `src/runner/claudeSdk/factory.ts`(`settingSources: []`), `src/runner/claudeSdk/runner.ts`(`mcpServers` 전달, `transcriptPath`), `src/harness/session.ts`, `src/main.ts`, `src/persona/create.ts:329`, `src/userConfig.ts`(`resolvePermissionMode`에서 Claude Code 단계 삭제)
- Delete: `src/claudeCodeSettings.ts`와 그 테스트
- Test: `test/harness-session.test.ts`, `test/runner-claudeSdk-runner.test.ts`, `test/main.test.ts`(있으면), `test/boundary.test.ts`

**Interfaces:**
- Consumes: Task 4 게이트·`preToolUseDecision`, Task 6 `createUserHookHandlers`, Task 7 `resolveHarnessConfig`·`createUseSkillTool`·`skillsSection`·`createSubdirRulebookHandler`.
- Produces:
  - `HarnessSessionDeps`에서 `systemAppend: string`을 `personaAppend: string`으로 바꾸고 `resolveConfig: () => Promise<ResolvedHarnessConfig>`, `saveAllowRules: (rules: string[], scope: "global" | "project") => Promise<void>`를 더한다.
  - 세션은 `start`·`replace`·재연결 때 `resolveConfig()`를 기다린 뒤(세대 확인) 연결한다. 실패하면 경고하고 빈 구성으로 연결한다.
  - `RunnerConfig.systemAppend` = 룰북 + `skillsSection` + `personaAppend`(빈 것은 빼고 빈 줄로 이음). `tools`에 `use_skill`, `disabledBuiltinTools`에 `"Skill"`, `mcpServers`는 구성 값.
  - 훅 등록 순서(생성자에서 한 번): 하네스 계획 모드 → 권한 규칙 `PreToolUse`(`preToolUseDecision`) → 사용자 훅(`createUserHookHandlers(() => this.userHooks)`) → 하위 디렉터리 룰북 → 인격. 연결마다 `this.userHooks`·규칙·하위 디렉터리 상태를 바꾼다(`/clear`·압축 뒤 `reset`).
  - SDK 실행기: `settingSources: []` 고정, 조사 세션도 같다. `mcpServers`를 SDK `mcpServers`에 하네스 도구 서버와 합쳐 넘긴다. SDK `init` 메시지의 `mcp_servers` 중 상태가 `failed`인 서버마다 `error`가 아닌 경고 한 줄(`"MCP 서버 <이름>에 연결하지 못했습니다"`)을 낸다(연결마다 한 번).
  - `resolvePermissionMode(cliMode, config)` — CLI → 앱 설정 → `default`.

- [ ] **Step 1:** 테스트: MCP `failed` 상태 경고; 가짜 `queryFn`의 옵션에 `settingSources: []`, `disallowedTools`에 `Skill`, `mcpServers`에 구성 MCP와 `harness`; 시스템 append 순서; 연결마다 `resolveConfig`를 다시 부름(`/clear` 뒤 바뀐 룰북 반영); `resolveConfig` 실패 때 경고·연결; 규칙 allow면 SDK `PreToolUse` 출력이 allow; 사용자 훅과 인격 처리기가 같은 분배기에서 순서대로; 경계 테스트 통과(`src/harness/**`가 `node:child_process`만 더 씀).
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck·`npm run build`.
- [ ] **Step 5:** Commit `feat: 하네스 구성으로 실행기 연결, settingSources 끊기`.

### Task 9: 가져오기 계약과 Claude Code 어댑터

**Files:**
- Create: `src/harness/import/types.ts`, `src/harness/import/fingerprint.ts`, `src/harness/import/sources/claudeCode.ts`, `src/harness/import/sources/index.ts`
- Test: `test/import-claude-code.test.ts`(임시 홈에 `.claude/`·`.claude.json` 고정 파일)

**Interfaces:**
- Produces:
  - spec 4절 `ImportSource`·`SourceItem`·`DetectResult`. `ImportPayload` = `{ kind: "rulebook"; text: string; files: { relPath: string; text: string }[] } | { kind: "skill"; name: string; dir: string } | { kind: "mcp"; name: string; server: McpServerSpec } | { kind: "hook"; event: HookEventName; group: HookMatcherGroup } | { kind: "permission"; lists: RuleLists; defaultMode?: SelectablePermissionMode } | { kind: "plugin"; name: string; version: string; dir: string; hooks?: HooksFile; mcpServers?: Record<string, McpServerSpec>; skillDirs: string[] } | { kind: "session"; sessionId: string; file: string }`.
  - `fingerprintText(text)`, `fingerprintJson(value)`(키 정렬), `fingerprintDir(dir)`(상대 경로 정렬 + 내용).
  - `createClaudeCodeSource({ homeDir }): ImportSource` — id `"claude-code"`, label `"Claude Code"`. 항목: 룰북(`CLAUDE.md`, `@` 참조 파일은 `files`로), 스킬(`skills/*/`), MCP(`~/.claude.json` 최상위 `mcpServers`), 훅(`settings.json` `hooks`의 이벤트·그룹마다, 이름은 spec 2절 규칙), 권한(`settings.json` `permissions` 하나, `/경로`는 `~/.claude/경로`로, `defaultMode` `bypassPermissions`→`bypass`), 켜진 플러그인(`enabledPlugins` 참 + `plugins/installed_plugins.json`의 `installPath`·`version`, 없으면 `plugins/cache/<마켓>/<이름>/<버전>/` 중 가장 최근), 세션(`projects/<cwd 키>/*.jsonl` 중 entrypoint `cli`, `listItems`에 `cwd` 인자가 필요하므로 세션은 `listSessions(cwd): Promise<SourceItem[]>` 별도 메서드). `command` 밖 훅 종류·`shell: "powershell"`은 `importable: false`, `"지원하지 않는 훅 종류"`.
  - `allSources({ homeDir, env }): ImportSource[]` — 등록 목록(Task 10이 채움).

- [ ] **Step 1:** 테스트: 감지 있음·없음; 항목 목록(종류·이름·importable); 지문이 내용 바뀌면 바뀜; 권한 `/경로` 바꾸기와 defaultMode; 플러그인 두 경로(installed_plugins.json 있음·없음)와 꺼진 플러그인 제외; 훅 `prompt` 종류는 importable false; CLI 세션만 나오고 `sdk-ts`는 안 나옴; 소스 파일을 쓰지 않음(읽기 전 mtime과 같음).
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: 가져오기 계약과 Claude Code 어댑터`.

### Task 10: 다른 CLI 어댑터

**Files:**
- Create: `src/harness/import/sources/codex.ts`, `gemini.ts`, `pi.ts`, `opencode.ts`, `cursor.ts`, `copilot.ts`, `commonSkills.ts`; Modify `src/harness/import/sources/index.ts`
- Test: `test/import-other-sources.test.ts`

**Interfaces:**
- Consumes: Task 9 계약·지문.
- Produces: 각 `create<Name>Source({ homeDir, env }): ImportSource`. id: `codex`, `gemini`, `pi`, `opencode`, `cursor`, `copilot`, `agents-skills`. 감지·룰북·스킬 경로는 spec 4절 CLI별 표 그대로(환경 변수 `CODEX_HOME`·`GEMINI_CLI_HOME`·`PI_CODING_AGENT_DIR`·`COPILOT_HOME`). 룰북·스킬은 `importable: true`. 그 CLI에 MCP·훅·권한 설정 파일이 있으면 하나의 항목(`kind`별)으로 `importable: false`, `"아직 가져올 수 없음"`(파일: Codex `config.toml`, Gemini `settings.json`의 `mcpServers`, OpenCode `opencode.json(c)`, Copilot `config.json`; 없으면 항목을 만들지 않는다). Cursor 룰북은 `rules`가 파일이면 그 파일, 폴더면 안의 `.md`·`.mdc`를 이름순으로 이어 하나의 룰북. Cursor 감지 `note`: `"Cursor 앱 설정의 User rules는 파일이 아니라 가져올 수 없습니다"`.

- [ ] **Step 1:** 테스트: 소스마다 감지 있음·없음, 환경 변수 경로, 룰북 파일 이름 우선순위(Codex override, Pi 이름 순서, Gemini `context.fileName` 문자열·배열), 스킬 목록, 가져올 수 없음 항목, 공통 위치 스킬이 다른 소스에 섞이지 않음.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: 다른 CLI 감지와 룰북·스킬 어댑터`.

### Task 11: 가져오기 엔진

**Files:**
- Create: `src/harness/import/status.ts`, `src/harness/import/apply.ts`, `src/harness/import/rulebookMerge.ts`
- Test: `test/import-status.test.ts`, `test/import-apply.test.ts`, `test/import-rulebook-merge.test.ts`

**Interfaces:**
- Consumes: Task 1 store, Task 9·10 소스, `ModelClient`(`src/harness/model/client.ts`).
- Produces:
  - `ItemStatus = "new" | "sourceChanged" | "appChanged" | "bothChanged" | "sourceGone" | "same"`.
  - `scanSources({ sources, store }): Promise<SourceScan[]>` — `SourceScan = { source: ImportSource; detect: DetectResult; items: { item: SourceItem; status: ItemStatus; ignored: boolean }[]; gone: SourceRecord[]; error?: string }`. 상태 규칙은 spec 4절 표와 `ignored`·룰북 규칙. 어댑터 예외는 그 소스만 `error`.
  - `pendingCount(scans): number` — `new`·`sourceChanged`·`bothChanged`·`sourceGone` 중 `ignored` 아닌 것.
  - `applyItem({ store, source, item, choice, merge }): Promise<ApplyResult>` — `choice: "import" | "skip" | "ignore" | "keepMine" | "takeSource" | "removeApp" | "keepApp"`. 종류별 쓰기: 스킬은 `skills/<name>/`로 폴더 복사, MCP는 `mcp.json`에 이름으로, 훅은 `hooks.json`의 그 이벤트에 그룹 추가·교체(기록의 이름으로 찾음), 권한은 `permissions.json` allow·ask·deny에 중복 없이 합치고 `defaultMode`는 앱 설정 `permissionMode`로(`writeUserConfig`를 `src/userConfig.ts`에 더함), 플러그인은 `vendor/<이름>@<버전>/` 복사(실패하면 만든 폴더 삭제) + 변수 바꾸기 + 옛 복사본 정리, 룰북은 `merge`(아래)로. 성공하면 `sources.json` 기록 갱신. `ApplyResult = { ok: true } | { ok: false; reason: string }`.
  - `mergeRulebook({ current, incoming, previous, model }): Promise<MergeDraft | { fallback: true }>` — `MergeDraft = { duplicates: string[]; additions: string[]; conflicts: { existing: string; incoming: string }[]; toolSpecific: string[] }`. `current`가 비었으면 모델을 부르지 않고 `{ additions: [incoming 전체] }`. 모델 요청은 structured(`schema`에 `maxItems` 넣지 않음, probe-results 경계 Step 4), 실패하면 `{ fallback: true }`. `applyMergeChoices(current: string, draft: MergeDraft, choices: { add: boolean; conflicts: ("keep" | "take")[] }): string`.
  - CLI 세션 들여오기: `importCliSessions({ items, records, configDir, onWarning }): Promise<MigrateResult>` — `src/harness/record/migrate.ts`에 `entrypoint`를 받는 진입점(`migrateSelectedSessions({ files, entrypoint: "cli", ... })`)을 더하고 쓴다. 이미 들여온 세션은 새 줄만.

- [ ] **Step 1:** 테스트: 상태 표 전부(룰북 포함)와 `ignored` 지문 규칙; 사라짐; 어댑터 예외 격리; 종류별 apply 결과 파일; 플러그인 새 버전 복사와 옛 복사본 삭제, 복사 실패 정리, 공백 든 configDir에서 훅 명령의 바뀐 경로가 따옴표로 감싸짐(Review Focus 1: 바꿀 때 `${CLAUDE_PLUGIN_ROOT}`가 따옴표 밖에 있으면 경로를 작은따옴표로 감쌈); 권한 합치기 중복 제거; 룰북 merge 빈 경우·가짜 모델 초안·모델 실패 fallback; `applyMergeChoices`; CLI 세션 들여오기와 다시 들여오기.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: 가져오기 상태·적용·룰북 합치기`.

### Task 12: `/import` 명령

**Files:**
- Create: `src/importFlow.ts`(질문 창 흐름, 화면 공용)
- Modify: `src/commands.ts`(`/import`, `/import sessions`, `HELP_TEXT`, `CommandContext.importFlow?`)
- Test: `test/import-flow.test.ts`, `test/commands.test.ts`

**Interfaces:**
- Consumes: Task 11 `scanSources`·`applyItem`·`mergeRulebook`·`applyMergeChoices`·`importCliSessions`, 질문 창 `UserQuestionPrompter`.
- Produces: `runImportFlow(io: { ask: UserQuestionPrompter; print: (text: string) => void; signal: AbortSignal }, deps: ImportFlowDeps): Promise<ImportSummary>` — spec 4절 `/import` 흐름 1~5. 문구: 요약 `"<라벨>: 새로 생김 N · 바뀜 N · 사라짐 N · 가져올 수 없음 N"`, 첫 질문 선택지 `"모두 가져오기" / "항목별로 고르기" / "건너뛰기"`, 항목 선택지 `"가져오기" / "건너뛰기" / "다시 묻지 않기"`, 둘 다 바뀜 `"내 것 유지" / "소스 것으로"`, 사라짐 `"앱 쪽 항목 지우기" / "그대로 두기"`, 훅·MCP 확인 `"이 명령들을 실행하게 됩니다. 가져올까요?"`, 결과 `"가져옴 N · 건너뜀 N · 실패 N"`(실패 이유 줄마다), 끝 안내 `"다음 연결부터 적용됩니다. 지금 대화에 적용하려면 /clear"`. 룰북 합치기 질문은 spec 4절. 질문 창이 취소되면(undefined) 거기서 멈추고 지금까지 결과만 출력. `runImportSessionsFlow(io, deps)` — 최신순 목록 복수 선택.
- 검사 안내: `checkImportChanges(deps): Promise<string | undefined>` — `pendingCount > 0`이면 `"가져올 설정 N개가 바뀌었습니다 — /import"`.

- [ ] **Step 1:** 테스트(가짜 질문 창 대본): 모두 가져오기, 항목별, 다시 묻지 않기, 둘 다 바뀜, 사라짐, 훅 확인 거절, 룰북 합치기 질문, 취소, 결과 줄, `/import sessions`, 바뀜 안내 문구.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: /import 명령`.

### Task 13: 시작 흐름 — 첫 실행 가져오기와 처음 여는 프로젝트

**Files:**
- Create: `src/startupFlow.ts`
- Modify: `src/ui/runOptions.ts`(`beforeStart?`), `src/commands.ts`(`startSession`이 `beforeStart`를 먼저), `src/ui/plain.ts`, `src/ui/ink/index.tsx`, `src/ui/ink/App.tsx`(시작 명령은 `beforeStart` 끝난 뒤), `src/main.ts`
- Test: `test/startup-flow.test.ts`, `test/commands.test.ts`

**Interfaces:**
- Consumes: Task 1 store, Task 12 `runImportFlow`·`checkImportChanges`.
- Produces:
  - `UiRunOptions.beforeStart?: (io: { ask: UserQuestionPrompter; print: (text: string) => void; signal: AbortSignal }) => Promise<void>`. 화면은 `beforeStart`가 끝난 뒤 `session.start`와 시작 명령을 낸다. 그동안 입력은 받지 않는다(plain: 프롬프트를 띄우지 않음, Ink: 입력창 대신 질문 창).
  - `runStartupFlow(io, deps: { store; cwd; interactive: boolean; importDeps; listProjectSettingFiles: (projectRoot) => Promise<string[]>; globalRuleCount: () => Promise<number> }): Promise<void>` — spec 4절 "언제 확인하는가"와 5절 "처음 여는 프로젝트". 순서: 첫 실행이고 interactive면 `runImportFlow`(끝나면 취소·건너뛰기여도 `sources.json`을 `{ items: {} }`로 만들어 다음엔 첫 실행이 아님, 건너뛰었으면 `"하네스가 비어 있습니다 — /import로 가져올 수 있습니다"`); 신뢰 질문(`trusted === null`이고 interactive, 읽을 파일이 없으면 묻지 않고 `false` 저장); 전역 적용 질문(`newProjects === "ask"`이고 `applyGlobal === null`); 첫 실행이 아니면 `checkImportChanges`를 백그라운드로 돌려 안내 줄. interactive가 아니면 아무것도 묻지 않고 저장하지 않는다.
  - 질문 문구는 spec 5절 그대로.

- [ ] **Step 1:** 테스트: 첫 실행 TTY→import 흐름 후 신뢰 질문; 첫 실행에서 취소(Review Focus 4)→`sources.json` 생김·안내 한 번; 비 TTY→질문 없음·저장 없음; 읽을 파일 없음→`trusted:false` 저장·질문 없음; `newProjects: "apply"`→전역 질문 없음; `startSession`이 `beforeStart`를 `session.start` 전에 기다림; 시작 명령이 `beforeStart` 뒤.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: 첫 실행 가져오기와 처음 여는 프로젝트 질문`.

### Task 14: `/permissions`·`/trust` 명령

**Files:**
- Modify: `src/commands.ts`(`/permissions`, `/trust`, `HELP_TEXT`), `src/main.ts`(명령 맥락에 store·cwd)
- Test: `test/commands.test.ts`

**Interfaces:**
- Consumes: Task 1 store, Task 7 `resolveHarnessConfig`.
- Produces: spec 5절 터미널 명령. 출력 형식: 출처 머리(`전역`·`이 프로젝트`·`저장소`, 전역 기본을 끈 프로젝트면 `전역(적용 안 함)`) 아래 `"<번호>. <allow|ask|deny> <규칙>"`, 해석 못한 규칙은 끝에 `" (해석 못함)"`. `/permissions rm <번호>`(저장소 규칙이면 `"저장소 규칙은 여기서 지울 수 없습니다. 그 프로젝트의 .claude/settings 파일에서 지워 주세요"`), `/permissions global on|off`, `/permissions new-projects ask|apply`, `/trust`(값·읽는 파일), `/trust on|off`. 바꾼 뒤 `"다음 연결부터 적용됩니다. 지금 대화에 적용하려면 /clear"`.

- [ ] **Step 1:** 테스트: 목록 번호·출처, rm(전역·프로젝트·저장소), global on/off, new-projects, trust 보기·바꾸기, 잘못된 인자 사용법 문구.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS·typecheck.
- [ ] **Step 5:** Commit `feat: /permissions·/trust 명령`.

### Task 15: 문서와 확인

**Files:**
- Modify: `README.md`(하네스 설정 절: 위치·가져오기·권한·훅·명령), `CLAUDE.md`(구조 표에 새 파일, `src/claudeCodeSettings.ts` 줄 삭제, 명령 목록), `docs/architecture/boundary-inventory.md`, `docs/roadmap.md`, `docs/suberpowers/notes/probe-results.md`(사용자 확인 체크리스트), 이 plan의 체크박스
- Test: 전체

- [ ] **Step 1:** `rg -n "settingSources" src` → `src/runner/claudeSdk/factory.ts`의 `[]`만. `rg -l "\.claude" src | rg -v "^src/harness/import/|^src/harness/record/migrate|^src/harness/config/"` → 출력 없음(Claude Code 경로를 읽는 곳은 어댑터·옮기기·구성 해석의 프로젝트 `.claude/` 읽기뿐).
- [ ] **Step 2:** `npx vitest run`, `npm run typecheck`, `npm run build` 통과.
- [ ] **Step 3:** 문서 갱신. probe-results에 사용자 확인 체크리스트: 첫 실행 `/import`로 Claude Code 가져오기 / 언어 규칙 훅이 동작(영어 줄에서 Stop 막힘) / suberpower 세션 시작 안내가 들어감(플러그인 훅) / 스킬을 `use_skill`로 부름 / MCP 서버(context7 등) 연결 / "항상 허용" 문구와 `/permissions` 목록 / bypass / 처음 여는 프로젝트 질문 / `/import sessions` / Gemini 룰북 합치기 초안.
- [ ] **Step 4:** Commit `docs: 하네스 저장소와 가져오기 문서·확인 목록`.
