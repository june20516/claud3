# 인격 성장(성격 변경 제안·승인) Implementation Plan

> **agentic worker에게:** REQUIRED SUB-SKILL: 이 plan을 task 단위로 구현하려면 suberpower:subagent-driven-development(권장) 또는 suberpower:executing-plans를 사용하세요. Step은 추적을 위해 checkbox(`- [ ]`) 문법을 사용합니다.

**Goal:** 원본 인격 파일은 그대로 두고, 승인된 성격 변경을 `<이름>.growth.json`에 쌓아 `<이름>.current.json`으로 투사한다. 기억이 쌓이면 백그라운드 Haiku가 변경 초안을 만들고, 메인 대화에서 인격이 꺼내 도구 `propose_profile_change`로 확정하려 할 때 질문 창에서 사용자가 `승인`한 것만 반영한다.

**Architecture:** `src/persona/growth/`에 순수 모듈(연산·growth 파일·투사·규칙·맥락·보고 문구)과 I/O 모듈(파일, 초안 Haiku, 추적기, MCP 도구, 명령)을 둔다. growth 파일 쓰기는 모두 추적기의 직렬화 큐에서 "잠금 안에서 디스크를 다시 읽고 → 변경 함수 → 쓰기"로 한다(관계 추적기와 같은 구조). 투사는 세션 시작 때 한 번 정해 런타임·기억·관계에 current 프로필로 넘기고, 초안·충돌은 시스템 append의 `## 마음에 담아 둔 변화`로 들어간다. 도구는 in-process MCP 서버로 붙이고 `allowedTools`로 SDK 권한 질문을 건너뛰며, 승인은 처리기 안의 질문 창이 맡는다.

**Tech Stack:** TypeScript, `@anthropic-ai/claude-agent-sdk`(`query`, `tool`, `createSdkMcpServer`), `zod`(v4, SDK의 peer 의존성), vitest.

**Spec:** `docs/suberpowers/specs/2026-12-15-persona-growth-design.md` (관계: `2026-12-14-persona-relationship-design.md`, 기억: `2026-11-19-persona-memory-design.md`)

## Global Constraints

- `--persona` 없이 실행하면 동작이 하나도 다르지 않다(`mcpServers`·`allowedTools`도 넣지 않는다). growth 파일이 없고 충돌·초안이 없으면 시스템 append가 지금과 글자 하나 다르지 않다.
- 원본 `<이름>.json`은 claud3가 쓰지 않는다. `PersonaProfile` 타입과 `validateProfile`은 바꾸지 않는다. `--validate-persona`는 `<이름>.current.json`도 이름 일치로 받는 것만 바뀐다(종료 코드·stderr 형식 그대로).
- 바꿀 수 있는 경로는 spec 3.1뿐이다. 그 밖의 경로(`name`, `speechLevel`, `relationship`, `sensitivity`, `workHours`, `directions.calm.extreme.*`, 프로토타입 키 등)는 검증에서 거부한다.
- 되돌리기는 숨은 비상구다: `/help`, `/growth` 출력·사용법 문구, 시스템 append, 도구 이름·설명 어디에도 `undo`·되돌리기를 쓰지 않는다. 코드 주석과 spec에만 적는다.
- 사용자 승인 없이 growth의 `changes`에 들어가는 길은 없다. `approve`를 부르는 곳은 도구 처리기의 `승인` 분기 하나뿐이다.
- 자동 테스트에서 실제 API를 호출하지 않는다. `queryFn`, 시계, id 생성기, 디렉터리, 전역 규칙 파일 경로, 질문 창을 주입한다. 테스트가 실제 `~/.config/claud3`를 읽으면 안 된다.
- `any` 타입 금지. 외부 입력(`unknown`, 모델 출력, 도구 입력)은 `isRecord`(`guards.ts`)로 좁혀 검증한다.
- 사용자에게 보이는 문구와 도구 결과 문구는 한국어. spec에 적힌 문구는 글자 그대로, 이 plan이 정한 문구도 글자 그대로 쓴다.
- 글자 수는 코드 포인트 단위(`charCount`, `sliceChars`).
- 수치 상수는 `src/persona/tuning.ts`: `GROWTH_SUMMARY_MAX = 200`, `GROWTH_TENDENCY_MAX = 100`, `GROWTH_ITEM_MAX = 100`(문자열 항목, `examples`의 `line`·`action`, `reactions`의 `note`·키워드 하나), `GROWTH_MESSAGE_MAX = 400`, `GROWTH_NOTE_MAX = 200`, `GROWTH_EVIDENCE_MAX = 3`, `GROWTH_DRAFT_MEMORIES = 20`, `GROWTH_RECENT_HISTORY = 5`, `GROWTH_DRAFT_MAX_FAILURES = 3`. 규칙 기본값은 `rules.ts`의 `DEFAULT_GROWTH_RULES = { minWeight: 12, minDays: 7, maxOps: 3 }`.
- growth 파일 쓰기는 `updateGrowth`(Task 3)만 한다: `withFileLock` 안에서 디스크를 다시 읽고 변경 함수를 적용해 `writeJsonAtomically`. 변경 함수가 같은 객체를 돌려주면 쓰지 않는다. 디스크 파일이 깨졌으면 쓰지 않고 던진다.
- growth 파일의 공유 상태 변경은 추적기의 직렬화 큐 안에서만 한다. 초안 Haiku 호출은 큐 밖에서 기다리고 결과 저장만 큐에 넣는다.
- 성장 처리의 실패·예외는 기분 턴과 기억 기록을 막지 않는다. 경고는 종류별로 실행당 한 번.
- 초안 Haiku 호출 옵션은 관계 단계 서술과 같다: `model: PROPOSAL_MODEL`, `tools: []`, `settingSources: []`, `persistSession: false`, `maxTurns: PROPOSAL_MAX_TURNS`, `maxBudgetUsd: PROPOSAL_BUDGET_USD`, `outputFormat` JSON schema, `PROPOSAL_TIMEOUT_MS` 시간 제한 `abortController`. 비용은 성공·실패 모두 `onCost`.
- 테스트는 실제 동작(파일 내용, 투사 결과, 출력 문구)을 단언한다. 가짜가 받은 인자는 그것이 계약일 때만 단언한다.
- TDD: 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. 각 task 끝에 `npm test`와 `npm run typecheck`가 모두 통과해야 한다.

## Review Focus

1. 원본이 성장분과 같은 일을 이미 함(persona-lab이 성장으로 추가된 말버릇을 원본에 넣음, 성장으로 지운 반응을 원본에서도 지움) → current에 그 말버릇이 한 번만 있고, 지운 반응은 건너뛰며 둘 다 충돌이 아니다. Task 2.
2. 모델·도구가 낸 연산이 형식 밖(`path: "name"`, `"directions.calm.extreme.tendency"`, `"__proto__"`, `catchphrases`에 객체 항목, `reactions` 항목의 `stress: 999`, 빈 문자열 `after`, 101자 항목) → 그 연산은 거부되고 이유가 `ops[<i>].<필드>: <이유>`로 나오며, 프로필은 바뀌지 않는다. Task 1.
3. 같은 세션에서 같은 경로를 두 번 승인(첫 승인으로 `summary` A→B, 이어서 B→C) → 두 번째 묶음의 `before`는 B, `base`는 원본 A이고, 투사 결과는 C다(세션 프로필은 그대로 A). Task 5.
4. 세션 사이에 원본이 바뀌어 대기 초안의 `set` `before`가 지금 값과 다름, 또는 `remove` 항목이 사라짐 → 시작 때 그 연산만 버리고 남은 게 없으면 초안을 비운다. 이미 승인된 `set`은 충돌로 표시되고 성장 값을 계속 쓴다. Task 5.
5. 승인 질문이 떠 있는 동안 다른 창이 같은 초안을 승인했거나 대기를 지움 → 이 창의 승인도 묶음으로 들어가고(묶음 id가 달라 둘 다 남음) 초안은 비고, 저장이 실패하면 `저장하지 못했어요: <이유>`이며 메모리·디스크 어디에도 들어가지 않는다. Task 5, Task 7.

---

### Task 1: 연산 — 경로, 검증, 적용, 문장

**Files:**
- Create: `src/persona/growth/changes.ts`
- Modify: `src/persona/tuning.ts`(Global Constraints의 `GROWTH_*` 상수)
- Test: `test/persona-growth-changes.test.ts`

**Interfaces:**
- Consumes: `PersonaProfile`·`MoodExample`·`PersonaReaction`·`DIRECTIONS`·`validateProfile`(`profile.ts`), `isRecord`, `charCount`, `REACTION_LIMIT`, `DIRECTION_LABELS`(`prompt.ts`)
- Produces:
  - `type TextPath`, `type ListPath` (spec 3.1), `TEXT_PATHS: readonly TextPath[]`, `LIST_PATHS: readonly ListPath[]`
  - `type ListItem = string | MoodExample | PersonaReaction`
  - `type ChangeOp` (spec 3.2)
  - `canonicalJson(value: unknown): string` — 키를 정렬한 JSON
  - `sameItem(a: unknown, b: unknown): boolean` — `canonicalJson` 같음
  - `readText(profile: PersonaProfile, path: TextPath): string`, `readList(profile: PersonaProfile, path: ListPath): readonly ListItem[]`
  - `validateProposedOps(raw: readonly unknown[], current: PersonaProfile, original: PersonaProfile, maxOps: number): { ops: ChangeOp[]; errors: string[] }` — 유효한 연산만 `ops`(입력 순서), 나머지는 `errors`. `set`은 `before = readText(current)`, `base = readText(original)`을 채운다
  - `applyOps(profile: PersonaProfile, ops: readonly ChangeOp[]): PersonaProfile` — 새 객체(입력 불변). `add`는 같은 항목이 있으면, `remove`는 없으면 건너뜀
  - `describeOp(op: ChangeOp): string`, `pathLabel(path: TextPath | ListPath): string`

- [x] **Step 1: 실패하는 테스트 작성**
  - `pathLabel`: `summary` → `소개`, `directions.calm.normal.tendency` → `평온 성향`, `directions.hot.extreme.tendency` → `뜨거움 극단 성향`(방향 이름은 `DIRECTION_LABELS`, 세기는 `보통`·`극단`), `speechExamples` → `말투 예시`, `catchphrases` → `말버릇`, `avoid` → `피할 표현`, `reactions` → `반응`, `directions.sunken.normal.examples` → `가라앉음 보통 예시`.
  - `describeOp`: `set summary A→B` → `소개: "A" → "B"`. `add catchphrases "…그러니까요."` → `말버릇 추가: "…그러니까요."`. `remove avoid "욕설"` → `피할 표현 삭제: "욕설"`. 예시 항목 `{ line: "네.", action: "(끄덕)" }` → `… 추가: "(끄덕) 네."`. 반응 항목 → `반응 추가: [츄르, 간식] stress −20, dopamine +25 — 말은 안 해도 좋아함`(`signed` 사용).
  - `validateProposedOps` 거부(Review Focus 2) — 각각 오류 문구 하나, 그 연산은 `ops`에 없음: `path: "name"` → `ops[0].path: 바꿀 수 없는 경로입니다`; `"directions.calm.extreme.tendency"`·`"__proto__"`도 같은 문구; `op: "move"` → `ops[0].op: set·add·remove 중 하나여야 합니다`; `set`의 `after`가 문자열 아님·빈 문자열(공백만 포함) → `ops[0].after: 비어 있지 않은 문자열이어야 합니다`; `summary` 201자 → `ops[0].after: 200자를 넘습니다`; `tendency` 101자 → `100자를 넘습니다`; `catchphrases`에 객체 → `ops[0].item: 문자열이어야 합니다`; 예시에 `line` 없음 → `ops[0].item: { line, action } 형식이어야 합니다`; 반응 `stress: 999` → `ops[0].item: 반응 형식이 맞지 않습니다`; `add` 항목이 이미 있음 → `ops[0].item: 이미 있는 항목입니다`; `remove` 항목이 없음 → `ops[0].item: 없는 항목입니다`; `set`의 `after`가 지금 값과 같음 → `ops[0].after: 지금 값과 같습니다`; 연산이 객체가 아님 → `ops[0]: 객체여야 합니다`; 같은 경로의 `set` 두 개 → 두 번째가 `ops[1].path: 같은 경로를 두 번 바꿀 수 없습니다`.
  - `maxOps` 3, 유효한 연산 4개 → 앞 3개가 `ops`, 넷째는 `ops[3]: 한 번에 3개까지 바꿀 수 있습니다`.
  - 채우기: 원본 `summary` A, current `summary` B에서 `set summary C` → `{ op: "set", path: "summary", before: "B", after: "C", base: "A" }`. 앞뒤 공백은 잘라 저장.
  - 항목 같음: `{ action: "x", line: "y" }`와 `{ line: "y", action: "x" }`는 같다. `remove`는 키 순서가 다른 항목도 찾는다.
  - `applyOps`: 입력 프로필이 바뀌지 않는다. 결과가 `validateProfile`을 통과한다. `add` 중복·`remove` 없음은 건너뛴다.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-growth-changes.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 경로는 허용 목록과의 문자열 일치로만 판단하고(`split(".")`로 아무 키나 따라가지 않는다), 읽기·쓰기는 `TextPath`·`ListPath`별 분기로 한다. 반응 항목 검사는 `profile.ts`의 반응 규칙(키워드 비어 있지 않은 문자열 배열, `stress`·`dopamine` `±REACTION_LIMIT` 정수, `note` 문자열)에 글자 수(`GROWTH_ITEM_MAX`)를 더한다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 성장 연산 검증·적용"`

---

### Task 2: growth 파일과 투사

**Files:**
- Create: `src/persona/growth/ledger.ts`, `src/persona/growth/project.ts`
- Test: `test/persona-growth-ledger.test.ts`, `test/persona-growth-project.test.ts`

**Interfaces:**
- Consumes: Task 1 전부
- Produces (`ledger.ts`):
  - `interface ChangeSet`, `interface GrowthDraft`, `interface GrowthFile` (spec 3.2·3.3)
  - `type GrowthEventKind = "approved" | "declined" | "withdrawn" | "nothing" | "undone"`, `interface GrowthEvent { kind: GrowthEventKind; at: string; changeId?: string; detail?: string }` — `detail`은 거절·철회 때 메시지·연산 문장(다음 초안 프롬프트의 "최근 이력"), 철회 이유
  - `emptyGrowthFile(): GrowthFile` — `revision 0`, 나머지 비움·`null`·0
  - `parseGrowthFile(value: unknown): GrowthFile | undefined` — 엄격 검증(연산은 Task 1 경로·형식, 모르는 `kind`는 실패)
  - 변경 함수(순수, 바꿀 게 없으면 같은 객체): `withDraft(file, draft): GrowthFile`(이미 초안이 있으면 같은 객체), `withApprovedSet(file, set: ChangeSet, now: Date): GrowthFile`(`changes` 끝에 추가, 같은 id면 같은 객체, `revision` +1, `draft` null, `lastDecisionAt`·`lastCheckedAt` = now, 이력 `approved`), `withDecision(file, kind: "declined" | "withdrawn", detail: string, now: Date): GrowthFile`(`draft` null, 두 시각 = now, 이력), `withNothing(file, now: Date): GrowthFile`(`lastCheckedAt` = now, `draftFailures` 0, 이력 `nothing`), `withDraftFailure(file, now: Date): GrowthFile`(+1, `GROWTH_DRAFT_MAX_FAILURES`에 닿으면 `lastCheckedAt` = now, `draftFailures` 0), `withUndone(file, changeId: string, now: Date): GrowthFile`(그 묶음에 `revertedAt`, `revision` +1, 이력 `undone`. 없거나 이미 되돌렸으면 같은 객체), `withProjection(file, meta: { baseFingerprint: string; revision: number }): GrowthFile`, `withDraftOps(file, ops: ChangeOp[]): GrowthFile`(초안 연산 교체, 빈 배열이면 `draft` null)
- Produces (`project.ts`):
  - `profileFingerprint(profile: PersonaProfile): string` — `canonicalJson`의 sha256 hex
  - `interface Conflict { path: TextPath; original: string; grown: string }`
  - `projectProfile(original: PersonaProfile, file: GrowthFile): { profile: PersonaProfile; conflicts: Conflict[]; valid: boolean }` — 검증 실패면 `profile`은 원본, `conflicts` 빈 배열, `valid: false`
  - `needsProjectionWrite(original: PersonaProfile, file: GrowthFile): boolean`

- [x] **Step 1: 실패하는 테스트 작성**
  - `parseGrowthFile`: `emptyGrowthFile()` 왕복. 허용 밖 경로가 든 묶음 → `undefined`. `version` 2 → `undefined`. 모르는 이력 `kind` → `undefined`.
  - 변경 함수 각각 위 계약대로(같은 객체 반환 경우 포함). `withDraftFailure` 세 번 → `draftFailures` 0, `lastCheckedAt` = 셋째 now.
  - `projectProfile`: 묶음 두 개를 승인 순으로 적용. `revertedAt` 있는 묶음 제외. Review Focus 1: 원본에 이미 있는 말버릇 `add` → 한 번만, 원본에 없는 반응 `remove` → 건너뜀, 둘 다 충돌 없음.
  - 충돌: `set summary` (`base` A, `after` B), 원본이 A' → `conflicts = [{ path: "summary", original: "A'", grown: "B" }]`, 결과 `summary` B. 뒤에 같은 경로 `set` (`base` A', `after` C)이 있으면 충돌 없음, 결과 C. 되돌린 묶음의 `set`은 충돌 판정에서도 빠진다.
  - 투사 결과가 `validateProfile`을 통과하지 못함: `directions.hot`을 지운 원본 객체(타입 단언으로 만든 테스트 입력) + 묶음 하나 → `valid: false`, `profile`은 그 원본 객체, `conflicts` 빈 배열.
  - `profileFingerprint`: 키 순서만 다른 두 프로필은 같다. 값 하나 다르면 다르다.
  - `needsProjectionWrite`: `projection` null → true. 지문·`revision` 같으면 false. 하나라도 다르면 true.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-growth-ledger.test.ts test/persona-growth-project.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — `profileFingerprint`는 `node:crypto`의 `createHash("sha256")`.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 성장 파일과 원본 투사"`

---

### Task 3: 규칙과 파일 읽기·쓰기

**Files:**
- Create: `src/persona/growth/rules.ts`, `src/persona/growth/store.ts`
- Modify: `src/persona/store.ts`(`COMPANION_SUFFIXES`에 `.growth.json`·`.current.json`·`.growth-rules.json`), `src/persona/validateFile.ts`(`.current.json` 이름 일치)
- Test: `test/persona-growth-store.test.ts`, 기존 `test/persona-store.test.ts`·`test/persona-validateFile.test.ts`에 사례 추가

**Interfaces:**
- Consumes: Task 2 `parseGrowthFile`·`emptyGrowthFile`, `withFileLock`, `writeJsonAtomically`·`isMissingFile`·`personasDir`, `configDir`
- Produces:
  - `interface GrowthRules { minWeight: number; minDays: number; maxOps: number }`, `DEFAULT_GROWTH_RULES`(동결)
  - `applyGrowthRulesOverride(base: GrowthRules, override: unknown): { rules: GrowthRules; issues: { path: string; message: string }[] }` — 범위: `minWeight` 1~200 정수, `minDays` 0~365 정수, `maxOps` 1~10 정수. 모르는 키는 `알 수 없는 항목입니다`, 범위 밖은 `<min>~<max> 정수여야 합니다`, 객체가 아니면 `path ""`·`객체가 아닙니다`
  - `growthPath(name, dir?)`, `currentProfilePath(name, dir?)`, `growthRulesPath(name, dir?)`, `globalGrowthRulesPath(dir = configDir())` → `<configDir>/growth-rules.json`
  - `loadGrowth(name: string, dir?: string): Promise<{ kind: "missing" } | { kind: "ok"; file: GrowthFile } | { kind: "broken" }>` — 읽기 자체 오류는 던진다. 깨진 파일을 옮기지 않는다
  - `updateGrowth(name: string, mutate: (file: GrowthFile) => GrowthFile, dir?: string): Promise<GrowthFile>` — 디스크가 없으면 `emptyGrowthFile()`에 적용, 깨졌으면 `성장 파일이 깨져 저장하지 않았습니다`로 던진다
  - `writeCurrentProfile(name: string, profile: PersonaProfile, dir?: string): Promise<void>`
  - `loadGrowthRules(name: string, paths: { globalPath: string; dir: string }): Promise<{ rules: GrowthRules; warnings: string[] }>` — 경고 문구: `성장 규칙 파일을 무시해요 (<경로>): <이유>`, `성장 규칙 항목을 무시해요 (<경로>): <항목> — <이유>`

- [x] **Step 1: 실패하는 테스트 작성** (임시 디렉터리)
  - 규칙: 기본값. 전역 `{ "minDays": 3 }` + 인격별 `{ "maxOps": 2, "minWeight": 0 }` → `{ 12, 3, 2 }`, 경고 하나(`minWeight — 1~200 정수여야 합니다`). 전역이 JSON 아님 → 경고 하나, 인격별은 적용.
  - `loadGrowth`: 없음 → `missing`. 깨진 JSON → `broken`이고 파일이 그 자리에 그대로(`.broken` 없음).
  - `updateGrowth`: 없는 파일에 `withNothing` → 파일 생성. 변경 함수가 같은 객체 → 파일을 만들지 않는다. 깨진 파일 → 던지고 파일 내용 그대로. 두 번의 `updateGrowth`를 동시에 → 둘 다 반영(잠금).
  - `writeCurrentProfile` → `<이름>.current.json`이 `validateProfile` 통과.
  - `listPersonas`: `yuri.json`, `yuri.growth.json`, `yuri.current.json`, `yuri.growth-rules.json` → `["yuri"]`.
  - `--validate-persona`: `yuri.current.json`(name `yuri`) → 종료 코드 0. `yuri.current.json`(name `rapi`) → 1, 이름 불일치 줄.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-growth-store.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 파일 읽기 구조는 `relationship/store.ts`를 따르되 깨진 파일은 옮기지 않는다.

- [x] **Step 4: 통과 확인** — `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 성장 규칙·파일 읽기와 쓰기"`

---

### Task 4: 초안 — 조건, 프롬프트, 모델

**Files:**
- Create: `src/persona/growth/draft.ts`
- Test: `test/persona-growth-draft.test.ts`

**Interfaces:**
- Consumes: Task 1~3, `Experience`, `formatMemoryDate`, `runStructuredQuery`·`OneShotQueryError`·`OneShotQueryFn`, `PROPOSAL_*` 상수
- Produces:
  - `draftWeight(file: GrowthFile, experiences: readonly Experience[]): number` — `at > lastCheckedAt`(null이면 전체) 기억의 중요도 합
  - `shouldDraft(file: GrowthFile, rules: GrowthRules, experiences: readonly Experience[], now: Date): boolean` — 초안 없음 ∧ 가중치 ≥ `minWeight` ∧ (`lastDecisionAt` null ∨ 경과 ≥ `minDays` × 24시간)
  - `selectDraftMemories(experiences: readonly Experience[], since: string | null): Experience[]` — 중요도 내림 → 최근 순, 최대 `GROWTH_DRAFT_MEMORIES`
  - `recentHistoryLines(file: GrowthFile): string[]` — 최근 `GROWTH_RECENT_HISTORY`개(승인 묶음의 메시지 + 연산 문장, 거절·철회 이력의 `detail`), 오래된 것부터, 각 줄 `<MM/DD> <승인|거절|철회>: <내용>`
  - `interface GrowthDraftInput { profile: PersonaProfile; memories: readonly Experience[]; stageText: string | null; recent: string[]; maxOps: number }`
  - `buildGrowthDraftPrompt(input: GrowthDraftInput): string`
  - `GROWTH_DRAFT_SCHEMA` — `{ change: boolean, note: string, ops: { op, path, after?, item? }[], evidence: string[] (maxItems GROWTH_EVIDENCE_MAX) }`, `change`·`note`·`ops`·`evidence` required
  - `interface GrowthDraftOutput { change: boolean; note: string; ops: unknown[]; evidence: string[] }`, `parseGrowthDraft(output: unknown): GrowthDraftOutput | undefined`
  - `type GrowthDraftModel = (input: GrowthDraftInput, signal?: AbortSignal) => Promise<GrowthDraftOutput>` — 실패하면 던진다
  - `createGrowthDraftModel(queryFn: OneShotQueryFn, env: Record<string, string | undefined>, onCost: (usd: number) => void): GrowthDraftModel`

- [x] **Step 1: 실패하는 테스트 작성**
  - `shouldDraft`: 중요도 3짜리 넷(12) → true, 셋(9) → false. `lastCheckedAt` 이전 기억은 세지 않는다. `lastDecisionAt`이 6일 23시간 전 → false, 7일 전 → true. 초안이 있으면 false.
  - `selectDraftMemories`: `since` 이후만, 정렬, 20개 제한.
  - 프롬프트에 들어가는 것: `displayName`, 바꿀 수 있는 필드 전부(소개, 각 성향, 말투 예시, 말버릇, 피할 표현, 반응, 예시 — `pathLabel`과 경로 이름을 함께), 기억 줄 `- [<id>] 12/18 요약 (소감)`, `stageText`가 있을 때만 `지금의 관계: …`, `최근 이력` 줄, 지침(`바꿀 것이 없으면 change를 false로`, `기억이 분명히 보여 주는 변화만`, `최근에 거절·철회된 방향은 다시 내지 않는다`, `연산은 최대 <maxOps>개`, `note는 <displayName>의 시점에서 200자 이내`, `evidence에는 위 기억의 id만`, 허용 경로 목록, `set`은 `after`만·`add`/`remove`는 `item`).
  - `parseGrowthDraft`: `note` 앞뒤 공백 제거·200자 자르기, `ops`가 배열이 아니면 `[]`, `evidence`는 문자열만 앞 3개, `change`가 불리언이 아니면 `undefined`.
  - 모델: 옵션이 Global Constraints와 같다. 성공·`OneShotQueryError` 비용 모두 `onCost`. 해석 실패 → `"성장 초안 형식이 맞지 않습니다"`로 던진다. 시간 제한으로 abort.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-growth-draft.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 모델 생성 구조는 `createStageProposalModel`(`relationship/proposal.ts`)을 따른다.

- [x] **Step 4: 통과 확인** — `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 성장 초안 조건과 Haiku 초안"`

---

### Task 5: 성장 추적기

**Files:**
- Create: `src/persona/growth/tracker.ts`
- Test: `test/persona-growth-tracker.test.ts`

**Interfaces:**
- Consumes: Task 1~4
- Produces:
  - `interface GrowthTrackerDeps { original: PersonaProfile; initialFile: GrowthFile; rules: GrowthRules; update: (mutate: (file: GrowthFile) => GrowthFile) => Promise<GrowthFile>; writeCurrent: (profile: PersonaProfile) => Promise<void>; model: GrowthDraftModel; experiences: () => readonly Experience[]; stageText: () => string | null; clock: () => Date; newId: () => string; onWarning: (message: string) => void }`
  - `type CommitResult = { ok: true } | { ok: false; reason: string }`
  - `type UndoResult = { ok: true } | { ok: false; kind: "missing" } | { ok: false; kind: "failed"; reason: string }`
  - `interface ApproveInput { message: string; ops: ChangeOp[]; evidence: string[]; userReply: string | null }`
  - `createGrowthTracker(deps: GrowthTrackerDeps): GrowthTracker`
  - `interface GrowthTracker`:
    - `current(): GrowthFile`
    - `sessionProfile(): PersonaProfile` — 만들 때 `projectProfile`로 정하고 세션 동안 바뀌지 않는다(대기 초안 재검증 전 파일 기준)
    - `sessionConflicts(): Conflict[]`, `projectionValid(): boolean`
    - `latestProfile(): PersonaProfile` — 승인·undo를 반영한 최신 투사(검증 기준)
    - `start(): Promise<void>` — reject하지 않는다. ① 투사가 유효하고 `needsProjectionWrite`면 `writeCurrent` 뒤 `withProjection` 저장(파일이 `emptyGrowthFile()`과 같으면 `writeCurrent`만 하고 저장은 건너뜀. 쓰기 실패는 경고 `현재 인격 파일을 쓰지 못했습니다: <이유>`, 투사 검증 실패는 경고 `성장을 얹은 인격이 형식에 맞지 않아 원본으로 엽니다`) ② 대기 초안을 `latestProfile`로 다시 검증해 `withDraftOps` ③ `void ensureDraft()`
    - `addExperiences(added: readonly Experience[]): Promise<void>` — reject하지 않는다. `void ensureDraft()`만 한다(기억 목록은 `experiences()`로 읽는다)
    - `ensureDraft(): Promise<void>` — reject하지 않는다. 진행 중이면 그 Promise
    - `approve(input: ApproveInput): Promise<CommitResult>`
    - `decline(detail: string): Promise<CommitResult>`, `withdraw(reason: string): Promise<CommitResult>`
    - `undo(changeId: string): Promise<UndoResult>`

- [x] **Step 1: 실패하는 테스트 작성** (가짜 디스크 `let disk; update = async (m) => (disk = m(disk))`, 실패 모드 전환, 가짜 모델·시계·id)
  - 시작: growth 파일이 없음(`initialFile`이 `emptyGrowthFile()`) → `sessionProfile()`은 원본, `start()` 뒤 `writeCurrent` 한 번, `update`는 부르지 않는다(growth 파일을 만들지 않음, spec 5절). 묶음이 하나 있는 파일에서 `start()` → `writeCurrent` 한 번, 디스크 `projection`이 원본 지문·`revision 1`. 그 디스크로 다시 만든 추적기의 `start()`는 `writeCurrent`를 부르지 않는다.
  - Review Focus 4: 대기 초안 `set summary`의 `before`가 지금 값과 다르고 다른 연산 하나는 유효 → `start()` 뒤 디스크 초안 연산 하나. 둘 다 무효 → 초안 null. 이미 승인된 `set`의 `base`가 원본과 다르면 `sessionConflicts()`에 그 경로.
  - 초안: 가중치 12를 채운 `experiences`에서 `addExperiences` → 모델 한 번(입력 `profile`은 `latestProfile`, `stageText`는 주입값, `maxOps`는 규칙), 출력 연산을 `validateProposedOps`로 거른 초안이 디스크에(`id = newId()`, `createdAt`, `note`, 입력에 없던 기억 id는 `evidence`에서 빠짐). 출력 `change: false` 또는 남은 연산 없음 → `withNothing`. 모델 실패 → `draftFailures` 1, 세 번째 실패 뒤 `lastCheckedAt` = now라 같은 기억으로는 더 부르지 않는다. 동시 `ensureDraft` 두 번 → 모델 한 번. 생성 중 다른 창이 초안을 넣으면 디스크 초안이 남는다.
  - `approve`: 디스크 `changes`에 묶음(`id = newId()`, `approvedAt`, `userReply`), `revision` +1, 초안 null. `latestProfile()`이 새 값, `sessionProfile()`은 그대로. `writeCurrent`가 새 투사로 불리고 `projection` 갱신. Review Focus 3: 같은 세션에서 `summary` A→B 승인 뒤 `validateProposedOps(…, latestProfile(), original)`로 만든 B→C 승인 → 두 번째 묶음 `before` B·`base` A, `latestProfile().summary` C. 저장 실패 → `{ ok: false, reason }`, `current()`·`latestProfile()` 그대로.
  - `decline("메시지 · 소개: …")` → 이력 `declined`·`detail`, 두 시각 now, 초안 null. `withdraw("이유")` → `withdrawn`. 초안이 없어도 `{ ok: true }`.
  - `undo`: 있는 id → `revertedAt`, `latestProfile()`에서 빠짐, `writeCurrent` 호출. 없는 id·이미 되돌린 id → `{ ok: false, kind: "missing" }`. 저장 실패 → `failed`. `lastDecisionAt`은 그대로.
  - Review Focus 5: 디스크에 다른 창이 넣은 묶음 `g-other`가 있는 채로 `approve` → 디스크에 둘 다, 순서는 `g-other` 다음.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-growth-tracker.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 모든 저장은 내부 `serialize` 큐 하나. 저장 성공 결과를 메모리 상태로 삼고, `revision`이 바뀌면 `latestProfile`을 다시 투사해 `writeCurrent`(실패는 경고만, 결과는 `{ ok: true }` 그대로)와 `withProjection`을 한다. 저장 실패는 메모리 상태를 바꾸지 않는다(관계 추적기의 "메모리에 적용 후 재시도"와 다르다: 승인·결정은 사용자에게 실패를 알리고 다시 시도하게 한다). 초안 결과 저장 실패는 경고 `인격 성장 초안을 저장하지 못했습니다: <이유>`.

- [x] **Step 4: 통과 확인** — `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 성장 추적기(초안·승인·결정)"`

---

### Task 6: 시스템 append의 맥락

**Files:**
- Create: `src/persona/growth/context.ts`
- Modify: `src/persona/prompt.ts`(`buildSystemAppend` 넷째 인자), `src/persona/runtime.ts`(deps에 `growth?: GrowthPromptContext | null`을 받아 넘김)
- Test: `test/persona-growth-context.test.ts`, 기존 `test/persona-prompt.test.ts`에 사례 추가

**Interfaces:**
- Consumes: Task 1 `describeOp`·`pathLabel`, Task 2 `Conflict`·`GrowthFile`, `formatMemoryDate`
- Produces:
  - `interface GrowthPromptContext { note: string | null; changes: string[]; evidence: string[]; conflicts: string[] }`
  - `buildGrowthPromptContext(file: GrowthFile, conflicts: readonly Conflict[], experiences: readonly Experience[]): GrowthPromptContext | null` — 초안도 충돌도 없으면 null. `changes`는 `describeOp`, `evidence`는 초안 `evidence` id로 찾은 기억 `<M/D> 요약 (소감)`(못 찾은 id는 뺌), `conflicts`는 `<라벨>: 원본은 "<original>", 지금은 "<grown>"`
  - `buildSystemAppend(profile, startup?, relationshipText?, growth?: GrowthPromptContext | null): string`

- [x] **Step 1: 실패하는 테스트 작성**
  - `buildGrowthPromptContext`: 초안·충돌 없음 → null. 충돌만 → `note` null, `changes` 빈 배열.
  - `buildSystemAppend`: `growth` 없음·null → 지금과 같은 문자열(기존 스냅샷 단언 그대로 통과). 있으면 `## 지금의 관계` 단락 뒤(없으면 인격 소개 단락 뒤), `## 말투 예시` 앞에 아래 단락이 그대로:
    ```
    
    ## 마음에 담아 둔 변화
    요즘 스스로 달라졌다고 느끼는 점이다. 꺼낼지, 언제 어떻게 꺼낼지는 네가 정한다. 사용자가 일에 몰두해 있으면 미뤄도 된다.
    확정하고 싶으면 propose_profile_change 도구로 사용자에게 묻고, 접기로 했으면 withdraw_profile_change 도구를 쓴다.
    - 메모: <note>
    - 바뀔 것: <changes[0]>
    - 바뀔 것: <changes[1]>
    - 근거: <evidence[0]>
    ```
    충돌이 있으면 이어서 `원본 인격 파일이 바뀌어 지금의 너와 다른 곳이 있다. 어떻게 할지 사용자와 이야기해 propose_profile_change로 정한다.` 한 줄과 `- <conflicts[i]>` 줄. 초안이 없으면 `메모`·`바뀔 것`·`근거` 줄이 없다.
  - 단락에 `undo`·`되돌` 글자가 없다.
  - 런타임: `growth` deps를 넘기면 `runtime.systemAppend`에 단락이 있다.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-growth-context.test.ts test/persona-prompt.test.ts` / Expected: FAIL

- [x] **Step 3: 구현**

- [x] **Step 4: 통과 확인** — `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 성장 초안·충돌을 시스템 append에"`

---

### Task 7: 도구와 승인 창

**Files:**
- Create: `src/persona/growth/tools.ts`
- Modify: `package.json`(`dependencies`에 `"zod": "^4.0.0"` — 이미 설치된 SDK peer 의존성을 명시만 한다. `npm install`)
- Test: `test/persona-growth-tools.test.ts`

**Interfaces:**
- Consumes: Task 1 `validateProposedOps`·`describeOp`, Task 5 `GrowthTracker`, `Experience`, `formatMemoryDate`, `UserQuestionPrompter`
- Produces:
  - `GROWTH_SERVER_NAME = "persona"`, `GROWTH_ALLOWED_TOOLS = ["mcp__persona__propose_profile_change", "mcp__persona__withdraw_profile_change"] as const`
  - `interface GrowthToolsDeps { tracker: GrowthTracker; original: PersonaProfile; maxOps: number; experiences: () => readonly Experience[]; ask: () => UserQuestionPrompter | undefined }`
  - `createProposeHandler(deps: GrowthToolsDeps): (args: { message: string; ops: unknown[]; evidence: string[] }, signal?: AbortSignal) => Promise<string>`
  - `createWithdrawHandler(deps: GrowthToolsDeps): (args: { reason: string }) => Promise<string>`
  - `createGrowthMcpServer(deps: GrowthToolsDeps): McpSdkServerConfigWithInstance` — `tool()` 두 개, 결과는 `{ content: [{ type: "text", text }] }`
  - `interface GrowthTools { server: McpSdkServerConfigWithInstance; allowedTools: readonly string[]; bindAsker(ask: UserQuestionPrompter | undefined): void }`, `createGrowthTools(deps: Omit<GrowthToolsDeps, "ask">): GrowthTools`

- [x] **Step 1: 실패하는 테스트 작성** (가짜 추적기는 실제 `createGrowthTracker` + 가짜 디스크로, 가짜 질문 창은 받은 요청을 기록하고 정해 둔 답을 돌려준다)
  - 검증 실패: 무효 연산 하나라도 → 질문 창을 띄우지 않고 결과 `변경을 확인하지 못했어요:\n- ops[0].path: 바꿀 수 없는 경로입니다`. 연산이 비어 있음 → `변경을 확인하지 못했어요:\n- ops: 바꿀 것이 없습니다`. `message`가 비었거나 400자 초과 → `- message: 1~400자여야 합니다`.
  - 질문 창 내용: header `성장`, 선택지 label `승인`(description `다음 세션부터 반영돼요`)·`거절`(description `이번 제안을 받지 않아요`), `multiSelect: false`, question은
    ```
    <message>

    바뀌는 것
    - <describeOp(op)>
    근거
    - <M/D> <요약> (<소감>)
    ```
    (근거가 없으면 `근거` 줄과 항목이 없다. `evidence`의 모르는 id는 뺀다.)
  - `승인` → 결과 `승인됐어요. 다음 세션부터 반영돼요.`, 디스크에 묶음(`message`, 검증된 연산, 근거). 저장 실패 → `저장하지 못했어요: <이유>`.
  - `거절` → `사용자가 거절했어요.`, 이력 `declined`의 `detail`이 `<message 앞 100자> · <describeOp 들을 " / "로 이음>`.
  - 직접 쓴 글 `"말버릇은 좋은데 소개는 그대로 둬"` → `사용자의 답: 말버릇은 좋은데 소개는 그대로 둬`, 디스크 변화 없음. 이어서 `승인` → 그 묶음의 `userReply`가 그 글. 그 뒤 승인 묶음의 `userReply`는 null(한 번 쓰면 비움).
  - 답 없음(`undefined`)·signal abort → `사용자가 답하지 않았어요.`, 디스크 변화 없음.
  - `ask()`가 undefined → `지금은 승인을 받을 수 없어요.`
  - 같은 처리기에서 두 번째 제안은 첫 승인 뒤의 `latestProfile`로 검증된다(Review Focus 3의 도구 쪽).
  - 철회 → `접어 두었어요.`, 이력 `withdrawn`·`detail` 이유. 저장 실패 → `저장하지 못했어요: <이유>`.
  - `createGrowthMcpServer`: 도구 이름 두 개, 각 설명에 `undo`·`되돌` 글자가 없다. `bindAsker` 전에는 `지금은 승인을 받을 수 없어요.`, 묶은 뒤에는 질문 창이 뜬다.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-growth-tools.test.ts` / Expected: FAIL

- [x] **Step 3: 구현**
  - 도구 입력 schema(zod): `message: z.string()`, `ops: z.array(z.object({ op: z.string(), path: z.string(), after: z.string().optional(), item: z.unknown().optional() }))`, `evidence: z.array(z.string())`, `reason: z.string()`. 형식 검사는 처리기의 `validateProposedOps`가 맡는다.
  - 도구 설명(모델이 읽는 글, 그대로): propose — `네 성격 서술을 바꾸자고 사용자에게 승인을 묻는다. message는 네 말투로 왜 달라졌는지 말하는 글이다. ops는 set(path, after) 또는 add/remove(path, item). 사용자가 승인해야만 반영되며 다음 세션부터 적용된다. 사용자가 직접 쓴 답은 그대로 돌려주니, 그 말에 맞게 다시 제안하거나 접으면 된다.` 뒤에 허용 경로 목록. withdraw — `마음에 담아 둔 변화를 이번에는 접는다. reason에 이유를 적는다.`
  - 직접 쓴 글은 처리기 클로저의 `pendingReply`에 두고 다음 `approve`의 `userReply`로 넘긴 뒤 비운다.

- [x] **Step 4: 통과 확인** — `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 성장 제안 도구와 승인 창"`

---

### Task 8: `/growth` 문구와 명령

**Files:**
- Create: `src/persona/growth/report.ts`, `src/persona/growth/commands.ts`
- Modify: `src/commands.ts`(`COMMAND_NAMES`에 `growth`, `CommandContext.growth?: Pick<PersonaGrowth, "report" | "undo">`, `HELP_TEXT`에 `/growth` 한 줄)
- Test: `test/persona-growth-report.test.ts`, 기존 `test/commands.test.ts`에 사례 추가

**Interfaces:**
- Consumes: Task 1 `pathLabel`, Task 2 `GrowthFile`·`Conflict`, Task 5 `GrowthTracker`, `askOne`·`PersonaCreateIo`(`create.ts`), `NO_PERSONA_MESSAGE`
- Produces:
  - `formatGrowthReport(file: GrowthFile, conflicts: readonly Conflict[], displayName: string): string`
  - `growthDisabledMessage(reason: string): string` → `성장 기능이 꺼져 있어요: <reason>`
  - `interface PersonaGrowth { report(): string; undo(changeId: string, io: PersonaCreateIo): Promise<void> }`
  - `createGrowthCommands(deps: { tracker: GrowthTracker; displayName: string }): PersonaGrowth`, `disabledGrowthCommands(reason: string): PersonaGrowth`

- [x] **Step 1: 실패하는 테스트 작성**
  - `formatGrowthReport`: 첫 줄 `성장`. 되돌리지 않은 묶음마다 `  <MM-DD> "<message 앞 20자, 넘으면 …>" — <요약>`. 요약은 연산을 경로 라벨별로 묶어 `set` → `<라벨> 바뀜`, `add` n개 → `<라벨> n개 추가`, `remove` n개 → `<라벨> n개 삭제`, `, `로 잇는다(처음 나온 순서). 묶음이 없으면 `  아직 달라진 곳이 없어요.`. 충돌이 있으면 마지막 줄 `  원본과 다른 곳: <라벨들 ", "> — <displayName>에게 전해 두었어요`. 대기 초안 내용(note·연산)은 나오지 않는다. 출력에 묶음 id·`undo`·`되돌`이 없다.
  - `/growth` → `report()` 출력. 인격 없음 → `NO_PERSONA_MESSAGE`. 꺼짐 → `성장 기능이 꺼져 있어요: <이유>`. `/growth 아무거나` → `사용법: /growth`.
  - 숨은 `/growth undo g-1`: 질문 창 header `성장`, question `이 변경을 되돌릴까요? <날짜> "<message 앞 20자>"`, 선택지 `되돌리기`/`취소`. `되돌리기` → `되돌렸어요. 다음 세션부터 반영돼요.`, 없는 id → 질문 없이 `그런 변경이 없어요.`, 저장 실패 → `되돌리지 못했어요: <이유>`, `취소`·답 없음 → `취소했어요.`. 턴 중이면 `턴이 끝난 뒤 다시 입력해 주세요`.
  - `HELP_TEXT`에 `/growth` 줄(`  /growth         인격이 자라 온 기록 (인격을 켰을 때)`)이 있고 `undo`가 없다.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-growth-report.test.ts test/commands.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 날짜는 로컬 `MM-DD`. `undo` 분기에는 "숨은 비상구(spec 4.6), 도움말·사용법에 내지 않는다" 주석을 단다.

- [x] **Step 4: 통과 확인** — `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): /growth 기록 보기"`

---

### Task 9: 시작 조립

**Files:**
- Modify: `src/persona/bootstrap.ts`, `src/config.ts`, `src/main.ts`
- Test: 기존 `test/persona-bootstrap.test.ts`, `test/config.test.ts`, `test/main.test.ts`에 사례 추가

**Interfaces:**
- Consumes: Task 3 store·규칙, Task 5 추적기, Task 6 `buildGrowthPromptContext`, Task 7 `createGrowthTools`, Task 8 명령
- Produces:
  - `OpenPersonaDeps.globalGrowthRulesPath?: string`, `OpenPersonaDeps.newId?: () => string`
  - `OpenPersonaResult`의 성공 쪽에 `growth: PersonaGrowth`, `growthTools?: GrowthTools`
  - `BaseOptionsParams.persona`에 `mcpServers?: Options["mcpServers"]`, `allowedTools?: string[]` → 옵션에 그대로(없으면 키 없음)

- [x] **Step 1: 실패하는 테스트 작성** (임시 디렉터리, 가짜 `queryFn`)
  - growth 파일 없음 → 런타임 프로필은 원본, `systemAppend`가 성장 전과 같고, `<이름>.current.json`이 생기며 growth 파일은 생기지 않는다.
  - 승인된 `summary` 변경이 든 growth 파일 → 런타임 `snapshot().profile.summary`가 성장 값, `systemAppend`에 성장 값, 기억 기록기·관계 추적기가 받는 프로필도 성장 값.
  - 대기 초안이 있으면 `systemAppend`에 `## 마음에 담아 둔 변화`.
  - growth 파일이 깨짐 → 경고 `성장 파일을 읽지 못해 이번 실행은 원본 인격으로 시작합니다: 성장 파일이 깨졌습니다`, 파일 그대로, `growthTools` 없음, `growth.report()`가 꺼짐 문구.
  - 기억 기록기의 `onRecorded`가 관계와 성장 추적기 둘 다에 전달된다(성장 쪽은 가중치를 채운 기억으로 모델 호출 한 번).
  - `buildBaseOptions`: `persona.mcpServers`·`allowedTools`가 있으면 옵션에 들어가고, `persona`가 없으면 두 키가 없다.
  - main: `growthTools.bindAsker`가 stdin이 TTY일 때 `ui.asker`로, 아니면 `undefined`로 불린다(main의 조립 함수를 테스트할 수 있는 형태가 이미 있으면 거기에, 없으면 `chooseStartupCommand`처럼 작은 순수 함수 `growthAskerFor(interactive: boolean, asker: UserQuestionPrompter): UserQuestionPrompter | undefined`로 떼어 테스트).

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-bootstrap.test.ts test/config.test.ts` / Expected: FAIL

- [x] **Step 3: 구현**
  - `openGrowth`를 `openRelationship`처럼 둔다: 규칙 → `loadGrowth` → `broken`이거나 읽기 오류면 경고 후 원본 프로필 + `disabledGrowthCommands`. 아니면 추적기 생성(`stageText`는 관계가 열린 뒤 읽도록 지연 함수), `await tracker.start()`.
  - 순서: 원본 읽기 → 기분 → 기억 → 성장(프로필 확정) → 관계(성장 프로필로) → 기록기·런타임(성장 프로필, `growth` 맥락은 `start()` 뒤의 `current()`로 만든다).
  - main: `buildBaseOptions`의 `persona`에 `mcpServers: { [GROWTH_SERVER_NAME]: growthTools.server }`, `allowedTools: [...growthTools.allowedTools]`. UI를 만든 뒤 `bindAsker`. `commandContext`에 `growth`.

- [x] **Step 4: 통과 확인** — `npm test`·`npm run typecheck`·`npm run build` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 성장을 인격 시작에 연결"`

---

### Task 10: 문서와 실제 확인

**Files:**
- Modify: `CLAUDE.md`(구조 표에 `src/persona/growth/*` 행, `prompt.ts`·`runtime.ts`·`bootstrap.ts`·`store.ts`·`validateFile.ts`·`commands.ts`·`config.ts`·`main.ts` 설명), `README.md`(명령·설정 절이 있으면 `/growth`와 `growth-rules.json` 위치. `undo`는 쓰지 않는다), spec(구현 중 바뀐 점), `docs/roadmap.md`(0단계 3 완료 표시), 이 plan 체크박스, 홈 메모리 `claud3-persona-growth.md`

- [x] **Step 1: 문서 갱신**
- [ ] **Step 2: 실제 확인 (사용자/controller 몫)** — `npm run dev -- --persona yuri`에서 `/growth`(`아직 달라진 곳이 없어요.`) → `yuri.current.json` 생성 확인 → 인격별 규칙 `{"minWeight": 1, "minDays": 0}`을 넣고 몇 턴 대화해 기억이 기록되면 초안이 생기는지(`yuri.growth.json`의 `draft`, 실제 Haiku 한 번) → 다시 시작해 유리가 꺼내는지, 직접 쓴 답에 반응하는지, 도구 승인 창에서 `승인` 뒤 다음 세션에 반영되는지 확인한다. 확인 뒤 테스트용 규칙 파일은 지운다. 결과를 사용자에게 보고한다.
- [x] **Step 3: 최종 확인** — `npm test`, `npm run typecheck`, `npm run build` 모두 통과
- [x] **Step 4: Commit** — `git commit -m "docs(persona): 성장 구현 반영"`
