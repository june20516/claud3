# 인격 관계 수치 Implementation Plan

> **agentic worker에게:** REQUIRED SUB-SKILL: 이 plan을 task 단위로 구현하려면 suberpower:subagent-driven-development(권장) 또는 suberpower:executing-plans를 사용하세요. Step은 추적을 위해 checkbox(`- [ ]`) 문법을 사용합니다.

**Goal:** 감쇠하지 않는 친밀도·신뢰 두 축을 원장(경험별 관계 변화 + 함께한 날)과 스냅샷으로 쌓고, 친밀도 단계마다 사용자가 승인한 태도 서술을 시스템 append에 넣으며, 두 축으로 사용자 기인 기분 이벤트의 증가 배율을 기울인다. `/relationship`(보기·`review`·`recompute`)을 더한다.

**Architecture:** `src/persona/relationship/`에 순수 모듈(규칙, 관계 파일·원장, 계산, 보고 문구)과 I/O 모듈(파일, 단계 서술 Haiku, 추적기, review·recompute 흐름)을 둔다. 관계 파일 변경은 모두 추적기(`tracker.ts`)의 직렬화 큐에서 "잠금 안에서 디스크를 다시 읽고 → 변경 함수 적용 → 쓰기"로 한다. 기억 기록기는 저장 성공 뒤 새 경험을 `onRecorded`로 넘기고, 런타임은 스냅샷을 읽어 배율을 곱하고 함께한 날을 알린다(기다리지 않음). 단계 서술은 세션 시작 때 한 번 정해 append에 들어간다.

**Tech Stack:** TypeScript, `@anthropic-ai/claude-agent-sdk`(`query`, hooks), vitest.

**Spec:** `docs/suberpowers/specs/2026-12-14-persona-relationship-design.md` (기억: `2026-11-19-persona-memory-design.md`, 컨디션: `2026-12-14-persona-condition-design.md`)

## Global Constraints

- `--persona` 없이 실행하면 동작이 하나도 다르지 않다. 관계 파일이 없는 인격은 시작값에서 시작하고, 0단계·확정 서술 없음이면 시스템 append가 지금과 글자 하나 다르지 않다.
- 인격 파일(`PersonaProfile`), `validateProfile`, `--validate-persona`는 바꾸지 않는다(persona-lab 계약).
- 관계는 패널·상태 줄에 내지 않는다. `/relationship` 계열 출력과 경고 문구만 예외다. 시스템 append에는 숫자를 넣지 않는다.
- 자동 테스트에서 실제 API를 호출하지 않는다. `queryFn`, 시계, 디렉터리, 전역 규칙 파일 경로(`globalRulesPath`)를 주입한다. 테스트가 실제 `~/.config/claud3`를 읽으면 안 된다.
- `any` 타입 금지. 외부 입력(`unknown`)은 `isRecord`(`guards.ts`)로 좁혀 검증한다.
- 사용자에게 보이는 문구는 한국어. spec에 적힌 문구는 글자 그대로 쓰고, 이 plan이 정한 문구도 글자 그대로 쓴다.
- 날짜 키는 로컬 시간 `YYYY-MM-DD`(`localDateKey`, 검사는 `isDateKey`, 둘 다 `condition/dates.ts`).
- 수치 상수는 `src/persona/tuning.ts`(spec 3.3 표 값 그대로). 관계 규칙 기본값만 `rules.ts`의 `DEFAULT_RELATIONSHIP_RULES`.
- 수치는 파일에 반올림하지 않은 값으로 두고, 화면·문구에는 **내림 정수**(`Math.floor`)로 보인다. 다음 단계까지 남은 양은 `Math.ceil(경계 − 친밀도)`(둘을 더하면 경계가 된다).
- 관계 파일 쓰기는 `updateRelationship`(Task 5)만 한다: `<파일>.lock` 잠금 안에서 디스크를 다시 읽고 변경 함수를 적용해 `writeJsonAtomically`. 변경 함수가 같은 객체를 돌려주면 쓰지 않는다.
- 관계 파일의 공유 상태 변경은 추적기의 직렬화 큐 안에서만 한다. 런타임의 기분 갱신은 기존 `serialize` 안에서 하고, 관계 저장을 기다리지 않는다(기분 대기열을 막지 않음).
- 관계 처리의 실패·예외(저장 실패, 제안 생성 실패, 스냅샷 읽기 예외)는 기분 턴과 기억 기록을 막지 않는다. 경고는 종류별로 실행당 한 번.
- Promise를 돌려주는 계약(`approve`, `recompute`, `review` 등)은 호출 지점까지 `await`한다. 결과를 버리는 곳은 "reject하지 않는다"고 적힌 함수(`addExperiences`, `addTogetherDay`, `ensureProposal`)뿐이다.
- 테스트는 실제 동작(파일 내용, 수치, 출력 문구)을 단언한다. 가짜 객체가 받은 인자를 단언하는 것은 그 인자가 계약일 때만(예: 모델 입력의 `request`).
- 단계 서술 Haiku 호출 옵션: `model: "claude-haiku-5-5"`, `tools: []`, `settingSources: []`, `persistSession: false`, `maxTurns: 3`, `maxBudgetUsd: PROPOSAL_BUDGET_USD`, `outputFormat` JSON schema, `PROPOSAL_TIMEOUT_MS` 시간 제한 `abortController`. 비용은 성공·실패 모두 `onCost`.
- TDD: 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. 각 task 끝에 `npm test`와 `npm run typecheck`가 모두 통과해야 한다.

## Review Focus

1. 두 창이 같은 경험을 동시에 기록함(두 프로세스가 같은 경험 id로 `onRecorded`, 한쪽은 디스크보다 뒤처진 메모리 상태) → 원장에 그 id가 한 번만 있고 스냅샷에 한 번만 반영되며, 두 번째 창이 덧붙인 다른 경험은 그 뒤에 붙는다. Task 5.
2. 규칙 파일이 일부만 틀림(전역 파일 `stages: [10, 30]`, 인격별 파일 `stages: [45, 20]`과 정상 `experience.scale: 1`) → `stages`는 전역 값, `scale`은 인격별 값, 경고는 그 항목 하나. 전역 파일이 JSON이 아니어도 인격별 파일은 적용된다. Task 1, Task 5.
3. 단계 경계 근처 오르내림과 단계 수가 줄어든 규칙(경계 20, 여유 5: 19.9 유지, 14.9 하강, 다시 19 유지, 20 상승. 이미 확정된 1단계로 다시 오르면 제안을 만들지 않음. 3단계에서 `stages`가 2개로 바뀜) → 단계가 흔들리지 않고, 확정 단계 재진입은 Haiku를 부르지 않으며, 줄어든 단계 수에서도 계산·보고가 깨지지 않는다. Task 3, Task 8, Task 9.
4. 하루 상한과 자정(같은 날 +4.5 세 번, 23:59와 다음 날 00:01 기록, 상한을 채운 뒤 음수) → 하루 합은 5에서 잘리고 자정 뒤 항목은 새 상한을 받으며 음수는 자르지 않는다. 자정을 넘긴 첫 사용자 입력은 새 날짜를 함께한 날로 넣는다. Task 3, Task 10.
5. 대기 제안과 값 없는 `--resume` 시작 명령이 겹침 → 시작 명령은 `/resume` 하나이고 제안은 파일에 그대로 남아 다음 세션에 뜬다. `--resume <id>`(고르기 아님)이면 `/relationship review`가 뜬다. Task 13.

---

## File Structure

| 파일 | 책임 |
|---|---|
| Create `src/persona/relationship/rules.ts` | 규칙 타입·기본값, 덮어쓰기 항목별 검증, 저장된 규칙 검증, 지문, `linear`, 바뀐 항목·기본값과 다른 항목 문구 (순수) |
| Create `src/persona/relationship/ledger.ts` | 관계 파일 타입·검증, 빈 파일, 원장 덧붙이기, 이력 넣기 (순수) |
| Create `src/persona/relationship/compute.ts` | 반영량, 증분 반영, 단계, 처음부터 계산, 규칙 변경 기록, 다시 계산, 수치 변화 문구, 민감도 배율 (순수) |
| Create `src/persona/relationship/proposal.ts` | 단계 서술 상태 도우미(순수), 프롬프트·schema·해석, Haiku 모델 |
| Create `src/persona/relationship/report.ts` | `/relationship` 문구, 다시 계산 미리보기, 꺼짐·대기 없음 문구 (순수) |
| Create `src/persona/relationship/store.ts` | 관계 파일 읽기·잠금 안 갱신, 규칙 파일 읽기·병합 |
| Create `src/persona/relationship/tracker.ts` | 관계 파일 메모리 상태·직렬화 큐·저장 재시도, 경험·함께한 날 반영, 제안 백그라운드 생성, 승인·다시 쓰기·다시 계산 저장 |
| Create `src/persona/relationship/review.ts` | `/relationship review`·`recompute` 흐름, 명령 묶음(`PersonaRelationship`) |
| Create `src/persona/fileLock.ts` | `memoryStore.ts`의 디렉터리 잠금을 옮긴 공용 `withFileLock` |
| Modify `src/persona/tuning.ts` | 관계 수치 8개 |
| Modify `src/persona/memory/memoryStore.ts` | `withFileLock`을 `fileLock.ts`에서 가져옴 |
| Modify `src/persona/memory/experience.ts` | `RelationshipDelta`, `Experience.relationship?` 검증 |
| Modify `src/persona/memory/recordPrompt.ts` | schema·프롬프트·해석에 `intimacy`·`trust` |
| Modify `src/persona/memory/recorder.ts` | 저장 성공 뒤 `onRecorded` |
| Modify `src/persona/store.ts` | 인격 목록에서 관계 파일 제외 |
| Modify `src/persona/prompt.ts` | `## 지금의 관계` 단락 |
| Modify `src/persona/runtime.ts` | 관계 배율, 함께한 날, append 서술 |
| Modify `src/persona/bootstrap.ts` | 규칙·관계 파일 읽기, 추적기 연결, 결과에 `relationship` |
| Modify `src/commands.ts`, `src/main.ts` | `/relationship` 계열, `HELP_TEXT`, 시작 명령 고르기 |
| Tests | 새 파일 `test/persona-relationship-{rules,ledger,compute,store,proposal,tracker,report,review}.test.ts`, 기존 `persona-memory-store`·`persona-memory-experience`·`persona-memory-recordPrompt`·`persona-memory-recorder`·`persona-store`·`persona-prompt`·`persona-runtime`·`persona-bootstrap`·`commands`·`main` 테스트 |

`tracker.ts`는 spec 2절 표에 없는 파일이다. spec이 부트스트랩에 맡긴 "원장에 넣고, 스냅샷을 갱신하고, 런타임에 알림"과 제안 생성 재시도를 테스트할 수 있게 한 곳에 모은 것이다(부트스트랩은 조립만 한다).

---

### Task 1: 관계 규칙

**Files:**
- Create: `src/persona/relationship/rules.ts`
- Test: `test/persona-relationship-rules.test.ts`

**Interfaces:**
- Consumes: `isRecord`(`guards.ts`), `EVENT_DELTAS`(`tuning.ts`), `MoodEventKind`(`mood.ts`)
- Produces:
  - `interface GainLine { at0: number; at100: number }`
  - `interface RelationshipRules` — spec 3.1 그대로. `sensitivity.events: MoodEventKind[]`
  - `DEFAULT_RELATIONSHIP_RULES: RelationshipRules` — spec 3.1의 기본값
  - `interface RuleIssue { path: string; message: string }`
  - `applyRulesOverride(base: RelationshipRules, override: unknown): { rules: RelationshipRules; issues: RuleIssue[] }`
  - `parseStoredRules(value: unknown): RelationshipRules | undefined` — 모든 항목이 있고 유효할 때만
  - `rulesFingerprint(rules: RelationshipRules): string` — 키를 정렬한 JSON
  - `linear(line: GainLine, value: number): number`
  - `describeRuleChanges(before: RelationshipRules, after: RelationshipRules): string[]` — `"experience.negativeFactor 0.5 → 0.7"`
  - `describeRuleOverrides(rules: RelationshipRules): string[]` — 기본값과 다른 항목 `"experience.negativeFactor 0.7"`

- [x] **Step 1: 실패하는 테스트 작성**
  - `applyRulesOverride(DEFAULT_RELATIONSHIP_RULES, {})` → 기본값과 같고 issue 없음.
  - 깊이 병합: `{ experience: { negativeFactor: 0.7 } }` → 그 값만 바뀐다. 배열은 통째로 교체: `{ stages: [30, 60] }` → `[30, 60]`, `{ sensitivity: { events: ["praise"] } }` → `["praise"]`.
  - 항목별 거부(그 항목만 `base` 값, 나머지는 반영): `start: { intimacy: 101, trust: 20 }` → intimacy 10, trust 20, issue `{ path: "start.intimacy", message: "0~100 범위의 수가 아닙니다" }`. 범위 메시지는 `"<최소>~<최대> 범위의 수가 아닙니다"`(`stageDropMargin` 21, `experience.scale` 2.1, `negativeFactor` 1.1, `fullNegativeImportance` 0.5, `dailyTogether.trust` −6, `dailyGainCap` 101, `sensitivity.trustToStressGain.at0` 2.1, 문자열 `"5"`).
  - `stages`가 `[45, 20]`, `[]`, `[0, 10]`, `[20, 20]`, 7개 → 거부, message `"1~100의 수 1~6개를 엄격히 오름차순으로 써야 합니다"`.
  - `events`에 `"hug"` → 거부, message `"알려진 기분 이벤트 종류가 아닙니다: hug"`. 알려진 종류는 `EVENT_DELTAS`의 키와 `"userAction"`·`"recall"`.
  - 모르는 키 `foo`, `experience.bar` → issue `"알 수 없는 항목입니다"`(값은 무시). 중간 객체가 객체가 아님(`experience: 3`) → issue `{ path: "experience", message: "객체가 아닙니다" }`, 그 아래 항목은 모두 `base`. 루트가 배열 → `base` 그대로, issue path `""`.
  - 층 쌓기(Review Focus 2): 전역 `{ stages: [10, 30] }`을 먼저, 인격별 `{ stages: [45, 20], experience: { scale: 1 } }`을 그 위에 → `stages [10, 30]`, `scale 1`, 두 번째 호출의 issue는 `stages` 하나.
  - `rulesFingerprint`: 키 삽입 순서만 다른 두 객체 → 같은 문자열, 값 하나 다르면 다른 문자열.
  - `linear({ at0: 1, at100: 0.7 }, 0)` 1, `100` 0.7, `50` → `toBeCloseTo(0.85)`.
  - `parseStoredRules`: 기본값 → 같은 값, 항목 하나 빠짐 → `undefined`, 범위 밖 → `undefined`.
  - `describeRuleChanges`: negativeFactor 0.5→0.7과 stages 교체 → `["stages [20,45,75] → [20,50,80]", "experience.negativeFactor 0.5 → 0.7"]`(항목 순서는 아래 Step 3의 순서, 배열은 공백 없는 JSON). `describeRuleOverrides(기본값)` → `[]`.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-relationship-rules.test.ts` / Expected: FAIL(모듈 없음)

- [x] **Step 3: 구현** — 잎 항목 15개를 이 순서로 한 목록에 두고(경로·범위·검사 함수) 덮어쓰기·저장 검증·문구가 모두 이 목록을 돈다: `start.intimacy`, `start.trust`, `stages`, `stageDropMargin`, `experience.scale`, `experience.negativeFactor`, `experience.fullNegativeImportance`, `dailyTogether.intimacy`, `dailyTogether.trust`, `dailyGainCap`, `sensitivity.trustToStressGain.at0`, `.at100`, `sensitivity.intimacyToDopamineGain.at0`, `.at100`, `sensitivity.events`. 범위는 spec 3.1. `parseStoredRules`는 기본값 위에 `applyRulesOverride`를 하되 issue가 하나라도 있거나 잎 하나라도 빠졌으면 `undefined`.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git add src/persona/relationship/rules.ts test/persona-relationship-rules.test.ts && git commit -m "feat(persona): 관계 규칙 기본값·검증·병합"`

---

### Task 2: 수치와 관계 파일·원장

**Files:**
- Modify: `src/persona/tuning.ts`
- Create: `src/persona/relationship/ledger.ts`
- Test: `test/persona-relationship-ledger.test.ts`

**Interfaces:**
- Consumes: `RelationshipRules`·`parseStoredRules`(Task 1), `isDateKey`, `isRecord`
- Produces:
  - `tuning.ts`: `RELATIONSHIP_HISTORY_MAX = 20`, `RELATIONSHIP_GAIN_DAYS = 8`, `STAGE_PROPOSAL_MAX_FAILURES = 3`, `STAGE_PROPOSAL_MEMORIES = 15`, `STAGE_TEXT_MAX = 200`, `STAGE_EVIDENCE_MAX = 3`, `PROPOSAL_BUDGET_USD = 0.05`, `PROPOSAL_TIMEOUT_MS = 60_000`
  - `RelationshipEntry`, `RelationshipSnapshot`, `ApprovedStage`, `StageProposal`, `RelationshipEvent`, `RelationshipFile` — spec 3.2 그대로. `interface DayGain { date: string; intimacy: number; trust: number }`(`gainsByDay` 원소)
  - `emptyRelationshipFile(rules: RelationshipRules): RelationshipFile` — spec 3.2 마지막 줄(시작값, 0단계, 반영 0개, `gainsByDay []`, `stages { approved: [], pending: null, proposalFailures: 0 }`, `history []`)
  - `parseRelationshipFile(value: unknown): RelationshipFile | undefined`
  - `appendLedger(file: RelationshipFile, added: { entries?: readonly RelationshipEntry[]; days?: readonly string[] }): RelationshipFile`
  - `pushHistory(file: RelationshipFile, event: RelationshipEvent): RelationshipFile`

- [x] **Step 1: 실패하는 테스트 작성**
  - `emptyRelationshipFile(DEFAULT)` → 스냅샷 `{ intimacy: 10, trust: 10, stage: 0, appliedEntries: 0, appliedDays: 0, gainsByDay: [], rules: DEFAULT }`.
  - `parseRelationshipFile`: 정상 파일(모든 필드 사용) → 같은 값. 거부(`undefined`): `version` 2, 항목 `intimacy` 4 또는 1.5, `importance` 0, `togetherDays`에 중복이나 `"2026-02-30"`, `appliedEntries`가 `entries` 길이보다 큼, 스냅샷 `intimacy` 101, `stage` −1, `snapshot.rules` 항목 누락, `approved[].stage` 0, `pending.request`가 숫자, `history[].kind` `"other"`.
  - `appendLedger`: 디스크 `entries [a, b]`에 `[b, c, c]`를 붙이면 `[a, b, c]`(새 것만, 넣은 순서, 같은 묶음 안 중복도 한 번). 날짜도 같은 방식. 새 것이 없으면 같은 객체(`toBe`). 스냅샷은 건드리지 않는다.
  - `pushHistory` 21번 → 20개, 마지막이 가장 최근.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-relationship-ledger.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 검증은 엄격하다(항목 하나라도 틀리면 파일 전체 `undefined`): `appliedEntries`·`appliedDays` 위치 표시가 원장과 맞아야 하기 때문이다. 시각 필드는 `Date.parse` 가능한 문자열, 수치 0~100, 원장 값 −3~3 정수.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 관계 수치 상수와 관계 파일·원장"`

---

### Task 3: 증분 반영과 단계

**Files:**
- Create: `src/persona/relationship/compute.ts`
- Test: `test/persona-relationship-compute.test.ts`

**Interfaces:**
- Consumes: Task 1·2 타입, `localDateKey`·`addDays`, `RELATIONSHIP_GAIN_DAYS`
- Produces:
  - `interface AxisValues { intimacy: number; trust: number }`
  - `entryDelta(entry: RelationshipEntry, rules: RelationshipRules): AxisValues`
  - `stageFor(intimacy: number, current: number, rules: Pick<RelationshipRules, "stages" | "stageDropMargin">): number`
  - `advanceSnapshot(file: RelationshipFile): RelationshipFile` — 새 항목이 없으면 같은 객체
  - `recomputeSnapshot(file: RelationshipFile, rules: RelationshipRules): RelationshipSnapshot` — 시작값·0단계에서 원장 전체

- [x] **Step 1: 실패하는 테스트 작성** (기본 규칙, 항목 `at`은 `new Date(2026, 11, 14, 10).toISOString()`처럼 로컬 시각으로 만든다)
  - 반영량: 중요도 2, intimacy +3 → 3. 중요도 2, intimacy −2 → −1(음수 배율). 중요도 3, trust −2 → −3(`fullNegativeImportance` 3 이상이라 배율 없음). `fullNegativeImportance: 4`면 중요도 3, −2 → −1.5.
  - 하루 상한(Review Focus 4): 같은 날 중요도 3, intimacy +3 세 개 → +4.5, +0.5, 0, 친밀도 15. 이어서 같은 날 −2(중요도 2) → −1, 자르지 않음. 같은 날 함께한 날(+1) → 0. 23:59 항목과 다음 날 00:01 항목(각 +4.5) → 둘 다 반영(+9). trust 상한은 따로 센다.
  - 함께한 날: `togetherDays ["2026-12-14"]` → 친밀도 11, 신뢰 10(`dailyTogether` 1, 0).
  - 처리 순서: 새 항목을 날짜(항목은 `localDateKey(at)`, 함께한 날은 그 키) 오름차순으로, 같은 날짜면 함께한 날 먼저, 같은 종류는 원장 순서로 반영한다. 반영 뒤 `appliedEntries`·`appliedDays`가 원장 길이와 같다.
  - 0~100 자르기: 친밀도 99 + 4.5 → 100, 신뢰 1 − 3 → 0.
  - 단계: `dailyGainCap: 100`으로 친밀도 10 → 50 한 번에 → 2단계(여러 단계). 하향 여유(Review Focus 3): 1단계 19.9 유지, 14.9 → 0단계, 다시 19 → 0단계 유지, 20 → 1단계. `stageFor`는 항목마다 다시 정한다.
  - 단계 수가 줄어듦(Review Focus 3): 스냅샷 3단계, `rules.stages [20, 45]` → 친밀도 80이면 2단계, 30이면 1단계. 예외 없음.
  - 단계가 오르면 `stages.proposalFailures`를 0으로 되돌린다. 내려가거나 그대로면 그대로.
  - `gainsByDay`: 12-01~12-10 함께한 날 10개 → 12-03~12-10의 8개만 남는다(가장 늦은 날짜에서 `RELATIONSHIP_GAIN_DAYS`일).
  - 새 항목 없음 → `toBe` 같은 객체.
  - 증분 = 처음부터: 세 날짜에 걸친 항목 6개·함께한 날 3개를 날짜 순으로 두 번에 나눠 `appendLedger`→`advanceSnapshot` 한 결과의 스냅샷이 `recomputeSnapshot(전체, 같은 규칙)`과 `toEqual`.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-relationship-compute.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — spec 4.3. 양수 반영량은 `min(d, max(0, dailyGainCap − 그날 이미 오른 양))`이고 실제 반영한 양만 `gainsByDay`에 더한다. `stageFor`: 현재 단계를 `stages.length` 이하로 줄인 뒤, 다음 경계 이상이면 오르기를 반복하고, `stages[s − 1] − stageDropMargin` 미만이면 내리기를 반복한다. `recomputeSnapshot`은 시작 스냅샷을 가진 파일로 `advanceSnapshot`을 재사용한다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 관계 증분 반영과 단계"`

---

### Task 4: 규칙 변경·다시 계산·민감도 배율

**Files:**
- Modify: `src/persona/relationship/compute.ts`
- Test: `test/persona-relationship-compute.test.ts`

**Interfaces:**
- Consumes: `rulesFingerprint`·`describeRuleChanges`·`linear`(Task 1), `pushHistory`(Task 2), `recomputeSnapshot`(Task 3), `CONDITION_GAIN_RANGE`
- Produces:
  - `applyRulesChange(file: RelationshipFile, rules: RelationshipRules, now: Date): RelationshipFile` — 지문이 같으면 같은 객체
  - `formatValueChange(before: RelationshipSnapshot, after: RelationshipSnapshot): string` — `"친밀도 52 → 47, 신뢰 38 → 38, 단계 2 → 2"`
  - `recomputeFile(file: RelationshipFile, rules: RelationshipRules, now: Date): RelationshipFile`
  - `interface GainPair { stressGain: number; dopamineGain: number }`
  - `relationshipGains(snapshot: RelationshipSnapshot): GainPair` — `snapshot.rules.sensitivity`로 `linear`
  - `combineGains(condition: GainPair, relationship: GainPair): GainPair` — 축별 곱을 `CONDITION_GAIN_RANGE`로 자름

- [x] **Step 1: 실패하는 테스트 작성**
  - 규칙 변경(spec 4.4): negativeFactor 0.7인 규칙 → `snapshot.rules`만 바뀌고 친밀도·신뢰·단계·`applied*`는 그대로, `history` 끝 `{ at: now.toISOString(), kind: "rulesChanged", detail: "experience.negativeFactor 0.5 → 0.7" }`. 여러 항목이면 `", "`로 잇는다. 같은 규칙 → `toBe`, 이력 없음.
  - `formatValueChange`: 전 `{52.7, 38, 2}`, 후 `{47.2, 38.9, 2}` → `"친밀도 52 → 47, 신뢰 38 → 38, 단계 2 → 2"`(내림).
  - 다시 계산(spec 4.5): 0.5에서 쌓은 뒤 0.7로 규칙 변경한 파일 → `recomputeFile(파일, 0.7 규칙, now)`의 스냅샷이 `recomputeSnapshot(파일, 0.7 규칙)`과 같고, `history` 끝이 `kind: "recomputed"`, detail은 `formatValueChange(전, 후)`. `stages.approved`·`pending`은 그대로. 단계가 오르면 `proposalFailures` 0.
  - `relationshipGains`: 기본 규칙에서 신뢰 0 → stress 1, 신뢰 100 → 0.7, 친밀도 100 → dopamine 1.3.
  - `combineGains({ stressGain: 1.8, dopamineGain: 0.5 }, { stressGain: 1.2, dopamineGain: 0.7 })` → `{ 2, 0.5 }`(2.16·0.35를 자름). `({1.2, 1}, {0.7, 1.3})` → `toBeCloseTo(0.84)`, `1.3`.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-relationship-compute.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — `recomputeFile`은 `stages`·원장은 두고 스냅샷만 바꾼 뒤 이력을 넣는다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 관계 규칙 변경 기록·다시 계산·민감도 배율"`

---

### Task 5: 공용 잠금과 관계·규칙 파일

**Files:**
- Create: `src/persona/fileLock.ts`, `src/persona/relationship/store.ts`
- Modify: `src/persona/memory/memoryStore.ts`, `src/persona/store.ts`
- Test: `test/persona-relationship-store.test.ts`, `test/persona-memory-store.test.ts`(그대로 통과), `test/persona-store.test.ts`

**Interfaces:**
- Consumes: `applyRulesOverride`·`DEFAULT_RELATIONSHIP_RULES`(Task 1), `parseRelationshipFile`·`emptyRelationshipFile`(Task 2), `appendLedger`(Task 2)·`advanceSnapshot`(Task 3)은 테스트에서, `writeJsonAtomically`·`isMissingFile`·`personasDir`, `configDir`(`usageStore.ts`)
- Produces:
  - `fileLock.ts`: `withFileLock<T>(filePath: string, task: () => Promise<T>, label: string): Promise<T>` — 시간 초과 메시지 `` `${label} 잠금을 얻지 못했습니다` ``. 대기·재시도·오래된 잠금 상수는 지금 값 그대로 옮긴다
  - `memoryStore.ts`는 `withFileLock(filePath, task, "기억 파일")`
  - `relationshipPath(name: string, dir?: string): string`(`<이름>.relationship.json`), `relationshipRulesPath(name: string, dir?: string): string`(`<이름>.relationship-rules.json`), `globalRelationshipRulesPath(dir: string = configDir()): string`(`relationship-rules.json`)
  - `loadRelationship(name: string, rules: RelationshipRules, dir?: string): Promise<{ file: RelationshipFile; warning?: string }>` — 없으면 빈 파일, 깨졌으면 `.broken`으로 옮기고 `warning: "관계 파일이 깨져 새로 시작합니다"`, 그 밖의 읽기 오류는 던진다
  - `updateRelationship(name: string, rules: RelationshipRules, mutate: (file: RelationshipFile) => RelationshipFile, dir?: string): Promise<RelationshipFile>` — 잠금(`label "관계 파일"`) 안에서 디스크를 읽어(없으면 `emptyRelationshipFile(rules)`) `mutate`, 결과가 같은 객체면 쓰지 않는다. 디스크가 깨졌으면 쓰지 않고 `"관계 파일이 깨져 저장하지 않았습니다"`로 던진다(실행 중에는 옮기지 않는다. 다음 시작 때 `loadRelationship`이 옮긴다)
  - `loadRelationshipRules(name: string, paths: { globalPath: string; dir: string }): Promise<{ rules: RelationshipRules; warnings: string[] }>` — 기본값 ← 전역 ← 인격별
  - `COMPANION_SUFFIXES`에 `.relationship.json`, `.relationship-rules.json`

- [x] **Step 1: 실패하는 테스트 작성** (임시 디렉터리)
  - 기존 기억 저장 테스트(잠금 3초 실패 메시지 `"기억 파일 잠금"`)가 그대로 통과한다. 관계 파일 잠금을 미리 만들어 두면 `updateRelationship`이 `"관계 파일 잠금을 얻지 못했습니다"`로 실패한다.
  - `loadRelationship`: 없음 → 시작값 파일, `warning` 없음, 파일이 생기지 않는다. JSON 깨짐·검증 실패 → `.broken` 생김, 경고 문구. 경로가 디렉터리(EISDIR) → reject.
  - `updateRelationship`: `mutate`가 디스크 내용을 받는다. 같은 객체를 돌려주면 파일이 생기지 않는다. 깨진 디스크 → reject, 파일 그대로.
  - 두 창 흉내(Review Focus 1): 빈 디스크에서 A가 `f => advanceSnapshot(appendLedger(f, { entries: [e1] }))`, B도 같은 변경을 `Promise.all`로 동시에 → 디스크 `entries`는 `[e1]`, 친밀도는 한 번만 오름. 이어서 B가 `[e1, e2]`를 붙이면 `[e1, e2]`이고 e2만 더 반영된다.
  - `loadRelationshipRules`: 파일 없음 → 기본값, 경고 없음. 전역이 JSON 아님 + 인격별 정상 → 인격별 값 적용, 경고 하나 `"관계 규칙 파일을 무시해요 (<전역 경로>): JSON 형식 오류: …"`로 시작. Review Focus 2 조합 → `stages [10, 30]`, `scale 1`, 경고 `"관계 규칙 항목을 무시해요 (<인격별 경로>): stages — 1~100의 수 1~6개를 엄격히 오름차순으로 써야 합니다"`. 인격별 파일 루트가 배열 → 경고 `"관계 규칙 파일을 무시해요 (<경로>): 객체가 아닙니다"`. 읽기 오류(디렉터리) → 그 파일만 무시하고 경고 `"관계 규칙 파일을 무시해요 (<경로>): <오류>"`.
  - `listPersonas`가 `yuri.relationship.json`·`yuri.relationship-rules.json`을 인격으로 세지 않는다.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-relationship-store.test.ts test/persona-memory-store.test.ts test/persona-store.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 잠금 코드는 `memoryStore.ts`에서 옮기기만 하고 동작을 바꾸지 않는다. 규칙 파일 읽기는 파일마다 "없음 → 건너뜀, 읽기 오류·JSON 아님·루트가 객체 아님 → 파일 경고, 그 밖 → `applyRulesOverride` 후 issue마다 항목 경고"다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 공용 파일 잠금과 관계·규칙 파일 읽기·저장"`

---

### Task 6: 기억 기록에 관계 변화

**Files:**
- Modify: `src/persona/memory/experience.ts`, `src/persona/memory/recordPrompt.ts`, `src/persona/memory/recorder.ts`
- Test: `test/persona-memory-experience.test.ts`, `test/persona-memory-recordPrompt.test.ts`, `test/persona-memory-recorder.test.ts`

**Interfaces:**
- Produces:
  - `experience.ts`: `interface RelationshipDelta { intimacy: number; trust: number }`, `Experience.relationship?: RelationshipDelta`
  - `recordPrompt.ts`: `RecordedItem = Pick<Experience, "summary" | "feeling" | "importance"> & { relationship: RelationshipDelta }`
  - `recorder.ts`: `MemoryRecorderDeps.onRecorded?: (experiences: readonly Experience[]) => void`

- [x] **Step 1: 실패하는 테스트 작성**
  - `parseMemoryFile`: `relationship: { intimacy: 1, trust: -2 }`는 유지. `{ intimacy: 5, trust: 0 }`이나 문자열 → 그 경험은 남고 `relationship` 키만 없다. `relationship`이 없는 옛 파일도 그대로 읽힌다.
  - `RECORD_SCHEMA` 항목에 `intimacy`·`trust`가 `{ type: "integer", enum: [-3, -2, -1, 0, 1, 2, 3] }`이고 `required`에 들어 있다.
  - 프롬프트에 아래 단락이 그대로 들어 있다(‘쓰는 법’ 단락 뒤).
    ```
    ## 관계 변화
    - intimacy(친밀도, −3~3 정수): 함께 한 일로 편해지거나 멀어진 정도. 예: 밤새 같이 버그를 잡음 +, 농담을 주고받음 +, 차갑게 대함 −.
    - trust(신뢰, −3~3 정수): 믿고 맡기거나 믿음이 깨진 정도. 예: 맡긴 일을 끝까지 해냄 +, 실수를 감싸 줌 +, 무시하거나 함부로 대함 −.
    - 대부분의 일은 0이다. 큰 값은 드물게.
    ```
  - `parseRecordOutput`: 축 값이 없음·4·1.5·`"2"` → 그 축 0, 기억 항목은 남는다. −3 → −3.
  - 기록기: 기록이 저장되면 `onRecorded`가 한 번, 이번에 만든 경험만(id `${sessionId}:${lastUuid}:${index}`, `relationship` 포함) 받는다. 두 번째 기록에서는 두 번째 경험만. 저장 실패 → 부르지 않는다. 0개 기록 → 부르지 않는다. `onRecorded`가 던져도 기록 결과(커서 이동)는 저장돼 있고 경고는 기존 한 번 규칙을 따른다.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-memory-experience.test.ts test/persona-memory-recordPrompt.test.ts test/persona-memory-recorder.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — `commit`이 성공 여부(`Promise<boolean>`)를 돌려주게 하고, `recordOnce`는 `addExperiences`에서 만든 새 경험 목록을 기억해 두었다가 성공했을 때만 넘긴다. `onRecorded` 호출은 try로 감싸 `warn`.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 기억 기록에 경험별 관계 변화"`

---

### Task 7: 단계 서술 제안

**Files:**
- Create: `src/persona/relationship/proposal.ts`
- Test: `test/persona-relationship-proposal.test.ts`

**Interfaces:**
- Consumes: Task 2 타입, `runStructuredQuery`·`OneShotQueryError`·`OneShotQueryFn`, `formatMemoryDate`(`prompt.ts`), `sliceChars`, Task 2 상수
- Produces:
  - 상태 도우미(순수): `highestApprovedStage(file: RelationshipFile): number`(없으면 0), `approvedFor(file: RelationshipFile, stage: number): ApprovedStage | undefined`(그 단계 이하에서 가장 높은 확정), `stageTextFor(file: RelationshipFile): string | null`(스냅샷 단계가 0이면 null), `needsProposal(file: RelationshipFile): boolean`, `withPending(file: RelationshipFile, proposal: StageProposal): RelationshipFile`, `replacePending(file: RelationshipFile, proposal: StageProposal): RelationshipFile`, `withApproved(file: RelationshipFile, proposal: StageProposal, now: Date): RelationshipFile`, `withProposalFailure(file: RelationshipFile): RelationshipFile`
  - `interface StageProposalInput { profile: PersonaProfile; stage: number; previousText: string; memories: readonly Experience[]; intimacy: number; trust: number; request: string | null }`
  - `selectProposalMemories(experiences: readonly Experience[], since: string | null): Experience[]`
  - `buildStageProposalInput(file: RelationshipFile, profile: PersonaProfile, experiences: readonly Experience[], stage: number, request: string | null): StageProposalInput`
  - `buildStageProposalPrompt(input: StageProposalInput): string`
  - `STAGE_PROPOSAL_SCHEMA` — `{ text: string, evidence: string[] (maxItems STAGE_EVIDENCE_MAX) }`, 둘 다 required
  - `interface StageProposalDraft { text: string; evidence: string[] }`, `parseStageProposal(output: unknown): StageProposalDraft | undefined`
  - `type StageProposalModel = (input: StageProposalInput) => Promise<StageProposalDraft>` — 실패하면 던진다
  - `createStageProposalModel(queryFn: OneShotQueryFn, env: Record<string, string | undefined>, onCost: (usd: number) => void): StageProposalModel`

- [x] **Step 1: 실패하는 테스트 작성**
  - `stageTextFor`: 스냅샷 0단계 → null. 확정 `[1]`, 2단계 → 1단계 서술. 확정 `[1, 3]`, 2단계 → 1단계. 확정 `[2]`, 1단계 → null.
  - `needsProposal`: 2단계, 확정 `[1]`, 대기 없음, 실패 0 → true. 실패 3 → false. 대기 있음 → false. 1단계, 확정 `[2]`(내려갔다 다시 오름) → false.
  - `withPending`: 대기가 비어 있고 `proposal.stage > highestApprovedStage`면 넣고 `proposalFailures` 0. 디스크에 이미 대기가 있으면(다른 창) 같은 객체. `replacePending`은 무조건 바꾼다. `withApproved`: 같은 단계 확정을 바꿔 넣고(`approvedAt` = now, `evidence` 유지) 대기를 비운다. `withProposalFailure`: +1.
  - `selectProposalMemories`: `since` 이후(`at > since`)만, 중요도 내림차순 → 최근 순, 최대 15개. `since` null이면 전체.
  - `buildStageProposalInput`: 확정이 없으면 `previousText`는 `profile.relationship`, `since` null. 1단계 확정이 있으면 2단계 입력의 `previousText`는 그 서술, 기억은 그 `approvedAt` 이후. `intimacy`·`trust`는 스냅샷 값.
  - 프롬프트: `displayName`, `summary`, `relationship`, `directions.calm.normal.tendency`, `현재 단계: 2`, `친밀도 38, 신뢰 52`(내림), 이전 서술, 기억 줄 `- 12/18 밤새 같이 테스트를 고쳤다 (소감)`, 지침 `두세 문장`·`200자 이내`·`숫자를 쓰지 않는다`·`근거 기억 요약 최대 3개`가 들어 있다. `request`가 있을 때만 `사용자 요청: <request>` 줄.
  - `parseStageProposal`: 앞뒤 공백 제거, 201자 → 200자, `evidence`는 빈 문자열을 뺀 앞 3개, `evidence`가 배열이 아니면 `[]`, `text`가 없거나 빈 문자열 → `undefined`.
  - 모델: 가짜 `queryFn`이 받은 옵션이 Global Constraints와 같다. 성공 비용과 `OneShotQueryError` 비용 모두 `onCost`. 해석 실패 → `"단계 서술 형식이 맞지 않습니다"`로 던진다. 가짜 타이머로 `PROPOSAL_TIMEOUT_MS`가 지나면 `abortController`가 abort된다.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-relationship-proposal.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 서술 지침: 인격(`displayName`)과 사용자의 지금 사이를 3인칭 두세 문장으로, 실제 기억을 근거로. 모델 생성 구조는 `createRecordModel`(`recorder.ts`)을 따른다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 관계 단계 서술 제안 생성"`

---

### Task 8: 관계 추적기

**Files:**
- Create: `src/persona/relationship/tracker.ts`
- Test: `test/persona-relationship-tracker.test.ts`

**Interfaces:**
- Consumes: `appendLedger`(Task 2), `advanceSnapshot`·`applyRulesChange`·`recomputeSnapshot`·`recomputeFile`·`formatValueChange`(Task 3·4), Task 7 도우미·`StageProposalModel`·`buildStageProposalInput`
- Produces:
  - `interface RelationshipTrackerDeps { profile: PersonaProfile; initialFile: RelationshipFile; rules: RelationshipRules; update: (mutate: (file: RelationshipFile) => RelationshipFile) => Promise<RelationshipFile>; model: StageProposalModel; experiences: () => readonly Experience[]; clock: () => Date; onWarning: (message: string) => void }`
  - `type CommitResult = { ok: true } | { ok: false; reason: string }`
  - `createRelationshipTracker(deps: RelationshipTrackerDeps): RelationshipTracker`
  - `interface RelationshipTracker`:
    - `current(): RelationshipFile`, `snapshot(): RelationshipSnapshot`
    - `start(): Promise<void>` — 지문이 다르면 규칙 변경을 기록해 저장하고, 제안을 백그라운드로 확인한다. reject하지 않는다
    - `addExperiences(experiences: readonly Experience[]): Promise<void>` — reject하지 않는다
    - `addTogetherDay(date: string): Promise<void>` — reject하지 않는다
    - `ensureProposal(): Promise<void>` — 만드는 중이면 그 Promise. reject하지 않는다
    - `approve(proposal: StageProposal): Promise<CommitResult>`
    - `rewrite(request: string | null): Promise<{ ok: true; proposal: StageProposal } | { ok: false; reason: string }>`
    - `previewRecompute(): { before: RelationshipSnapshot; after: RelationshipSnapshot }`
    - `recompute(): Promise<{ ok: true; detail: string } | { ok: false; reason: string }>`

- [x] **Step 1: 실패하는 테스트 작성** (가짜 디스크: `let disk; update = async (m) => (disk = m(disk))`, 실패 모드 전환 가능. 가짜 모델, 가짜 시계)
  - `addExperiences`: `relationship`이 있고 한 축이라도 0이 아닌 경험만 항목(`{ id, at, importance, intimacy, trust }`)이 되고, 디스크 스냅샷이 오른다. 같은 id를 두 번 넣어도 한 번.
  - `addTogetherDay("2026-12-14")` 두 번 → `togetherDays` 하나.
  - 저장 실패: `update`가 던지면 경고 한 번 `"인격 관계를 저장하지 못했습니다: <이유>"`, `current()`는 변경을 반영한다. `update`를 되살린 뒤 `addTogetherDay` → 디스크에 앞서 못 쓴 항목과 새 날짜가 모두 들어 있다(재시도). 두 번째 실패에는 경고가 없다. 세 메서드 모두 reject하지 않는다.
  - `start()`: 규칙이 다르면 디스크 이력에 `rulesChanged`, 수치 그대로. 그 저장이 실패하면 다음 갱신 때 규칙 변경이 함께 저장된다. 규칙이 같고 파일이 없으면 `update`의 결과가 같은 객체라 디스크가 그대로다. 시작할 때 이미 대기 없이 확정보다 높은 단계면(spec 4.6.1) `start()` 뒤 모델이 한 번 불린다.
  - 제안: 경험으로 1단계에 오르면 모델이 `stage 1`, `request null` 입력으로 한 번 불리고 디스크 `pending`에 `{ stage: 1, text, evidence, createdAt: 시계, request: null }`. 모델 실패 → `proposalFailures` 1, 다음 갱신 때 다시 부른다. 세 번 실패 뒤에는 더 부르지 않고, 다음 단계로 오르면 다시 부른다.
  - 확정된 단계 재진입(Review Focus 3): 확정 `[1]`, 1단계에서 14로 떨어졌다 20으로 다시 오름 → 모델을 부르지 않는다.
  - `ensureProposal` 동시 두 번 → 모델 한 번. 생성 중에 다른 창이 디스크에 대기를 넣었으면 디스크 대기가 남는다.
  - 대기·실패 기록 저장 뒤에는 `ensureProposal`을 다시 부르지 않는다(실패 직후 재호출 없음).
  - `approve` → 디스크 확정에 들어가고 대기가 비며 `{ ok: true }`, 확정 뒤 더 높은 단계가 필요하면 제안을 확인한다. 저장 실패 → `{ ok: false, reason }`.
  - `rewrite("좀 더 다정하게")` → 모델 입력 `request`가 그 글이고 `stage`는 대기의 단계, 디스크 대기가 새 서술(`request` 저장)로 바뀐다. 모델 실패 → `{ ok: false }`, 대기 그대로, `proposalFailures` 그대로.
  - `previewRecompute()`의 `after`가 `recomputeSnapshot(current, rules)`. `recompute()` → 디스크 스냅샷 교체, `detail`은 `formatValueChange`.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-relationship-tracker.test.ts` / Expected: FAIL

- [x] **Step 3: 구현**
  - 모든 저장은 내부 `serialize` 큐 하나로 줄 세운다. 공통 저장 함수는 디스크 파일에 차례로 "(규칙 변경이 남아 있으면) `applyRulesChange` → 아직 못 쓴 항목·날짜 `appendLedger` → `advanceSnapshot` → 추가 변경"을 적용한다. 성공하면 결과를 메모리 상태로 삼고 못 쓴 목록을 비운다. 실패하면 같은 변경을 메모리 상태에 적용하고 목록은 남긴다.
  - 원장·규칙 변경 저장이 성공하면 `void ensureProposal()`. 제안 생성은 큐 밖에서 기다리고(60초가 저장을 막지 않게), 결과 저장(`withPending`/`withProposalFailure`)만 큐에 넣는다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 관계 추적기(원장 저장 재시도·제안 생성)"`

---

### Task 9: `/relationship` 문구

**Files:**
- Create: `src/persona/relationship/report.ts`
- Test: `test/persona-relationship-report.test.ts`

**Interfaces:**
- Consumes: Task 2 타입, `describeRuleOverrides`(Task 1), `formatValueChange`(Task 4), `approvedFor`(Task 7), `signed`·`sliceChars`·`charCount`, `localDateKey`
- Produces:
  - `formatRelationshipReport(input: { file: RelationshipFile; experiences: readonly Experience[] }): string`
  - `formatRecomputePreview(before: RelationshipSnapshot, after: RelationshipSnapshot): string`
  - `relationshipDisabledMessage(reason: string): string` — `` `관계 파일을 읽지 못해 이번 실행은 관계 없이 시작했어요: ${reason}` ``
  - `NO_PENDING_MESSAGE = "대기 중인 제안이 없어요."`

- [x] **Step 1: 실패하는 테스트 작성**
  - spec 4.9 예시 그대로: 친밀도 38.4, 신뢰 52, 1단계, 규칙은 기본값에 negativeFactor 0.7, 확정 1단계 서술 `"이제 선배가 바쁠 때 말을 줄여 줄 줄 안다. 농담에도 웃어 준다."`, 항목 `{ id: "e1", at: 2026-12-18 로컬, importance: 3, intimacy: 3, trust: 1 }`과 그 경험 요약 `"밤새 같이 테스트를 고쳤다"`, 이력 `rulesChanged` at 2026-12-20 로컬 →
    ```
    관계
      친밀도 38 (2단계까지 7) · 신뢰 52
      단계 1: 이제 선배가 바쁠 때 말을 줄여 줄 줄 안다…
      대기 중인 제안: 없음
      최근 관계를 움직인 기억
        12-18 밤새 같이 테스트를 고쳤다 (친밀도 +3, 신뢰 +1)
      적용 중인 규칙: 기본값 + experience.negativeFactor 0.7 (12-20부터)
    ```
  - 단계 서술은 24자를 넘으면 앞 24자(끝 공백 제거)와 `…`. 24자 이하면 그대로.
  - 마지막 단계(다음 경계 없음) → `친밀도 80 · 신뢰 52`. 단계 수가 줄어 스냅샷 단계가 `stages.length`보다 큼 → 괄호 없음, 예외 없음(Review Focus 3).
  - 확정 서술 없음 → `단계 0: 확정된 서술 없음`. 대기 있음 → `대기 중인 제안: 2단계 (/relationship review)`.
  - 항목 없음 → `  최근 관계를 움직인 기억: 없음` 한 줄. 항목은 최근 3개, 최근 것부터. 경험이 지워졌으면 요약 자리에 `(지워진 기억)`. 음수는 `−`(`signed`), 0은 `0`.
  - 기본값과 같으면 `적용 중인 규칙: 기본값`. 다르지만 `rulesChanged` 이력이 없으면 `(…부터)` 없이.
  - `formatRecomputePreview` →
    ```
    처음부터 다시 계산한 결과
      친밀도 52 → 47, 신뢰 38 → 38, 단계 2 → 2
      "지금부터만"으로 적용했던 이전 규칙들은 무시하고 원장 전체를 지금 규칙으로 계산해요.
    ```

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-relationship-report.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 날짜는 로컬 `MM-DD`(`localDateKey(...).slice(5)`). 수치 변화 줄은 `formatValueChange`를 쓴다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): /relationship 문구"`

---

### Task 10: 주입과 런타임

**Files:**
- Modify: `src/persona/prompt.ts`, `src/persona/runtime.ts`
- Test: `test/persona-prompt.test.ts`, `test/persona-runtime.test.ts`

**Interfaces:**
- Consumes: `relationshipGains`·`combineGains`(Task 4), `RelationshipSnapshot`(Task 2), `localDateKey`
- Produces:
  - `buildSystemAppend(profile: PersonaProfile, startup?: StartupMemories, relationshipText?: string | null): string`
  - `interface PersonaRelationshipDeps { snapshot: () => RelationshipSnapshot; addTogetherDay: (date: string) => Promise<void>; stageText: string | null }`
  - `PersonaRuntimeDeps.relationship?: PersonaRelationshipDeps` — 없으면 배율 1, 함께한 날 없음, 서술 없음

- [x] **Step 1: 실패하는 테스트 작성**
  - prompt: `buildSystemAppend(profile)`과 `buildSystemAppend(profile, undefined, null)`이 같다(기존 테스트 그대로 통과). 서술이 있으면 `사용자와의 관계: …` 줄 바로 뒤에 `""`, `"## 지금의 관계"`, 서술, 그다음 기존 `""`, `"## 말투 예시"`. 기억 단락과 함께 써도 둘 다 들어간다.
  - runtime, `relationship` 없음: 기존 테스트가 그대로 통과한다.
  - 배율(spec 4.8): 기본 규칙, 신뢰 100(stress ×0.7) → 인격을 향한 욕(`toneJudge`가 `persona`) stress 증가가 10 × 민감도 배율 × 0.7. `toolFailure`(대상 아님)는 배율 없이 4.
  - 컨디션과의 곱: 시트 `weekdays`로 stressGain 1.5, 규칙 `trustToStressGain { at0: 1, at100: 2 }`·신뢰 60(×1.6) → 욕은 1.5 × 1.6 = 2.4가 잘린 2배, `toolFailure`는 1.5배.
  - 갱신 반영: `snapshot()`이 중간에 다른 값을 돌려주면 다음 이벤트부터 그 값.
  - 함께한 날: 첫 사용자 입력 → `addTogetherDay("2026-12-14")` 한 번. 같은 날 두 번째 → 부르지 않음. 첫 입력이 기계 입력(source `"system"` 또는 `<task-notification>`) → 부르지 않고, 이어진 사용자 입력에서 부른다. 자정 뒤 사용자 입력 → 새 날짜로 부른다(Review Focus 4).
  - 기다리지 않음: `addTogetherDay`가 끝나지 않는 Promise여도 `UserPromptSubmit` 훅이 끝난다.
  - 예외 격리: `snapshot()`이 던지면 경고 한 번 `"인격 관계 처리 오류: <이유>"`, 턴은 정상이고 그 이벤트는 컨디션 배율만.
  - `systemAppend`에 `stageText`가 있으면 `## 지금의 관계` 단락이 있다.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-prompt.test.ts test/persona-runtime.test.ts` / Expected: FAIL

- [x] **Step 3: 구현**
  - `apply`: 이벤트 종류가 `snapshot.rules.sensitivity.events`에 있으면 `combineGains(condition, relationshipGains(snapshot))`, 아니면 지금처럼 컨디션 배율. 스냅샷 읽기·계산을 try로 감싼다.
  - `onPrompt`의 사용자 입력 분기에서 오늘 날짜가 실행 중 기록한 날짜 집합(메모리)에 없으면 넣고 `void relationship.addTogetherDay(today)`.
  - `systemAppend: buildSystemAppend(profile, memory?.startup, deps.relationship?.stageText ?? null)`.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 관계 서술 주입과 민감도 배율·함께한 날"`

---

### Task 11: review·recompute 흐름

**Files:**
- Create: `src/persona/relationship/review.ts`
- Test: `test/persona-relationship-review.test.ts`

**Interfaces:**
- Consumes: `RelationshipTracker`(Task 8), `formatRelationshipReport`·`formatRecomputePreview`·`relationshipDisabledMessage`·`NO_PENDING_MESSAGE`(Task 9), `askOne`·`errorReason`·`PersonaCreateIo`(`create.ts`)
- Produces:
  - `interface PersonaRelationship { report(): string; review(io: PersonaCreateIo): Promise<void>; recompute(io: PersonaCreateIo): Promise<void>; hasPendingProposal(): boolean }`
  - `createRelationshipCommands(deps: { tracker: RelationshipTracker; profile: PersonaProfile; experiences: () => readonly Experience[] }): PersonaRelationship`
  - `disabledRelationshipCommands(reason: string): PersonaRelationship` — `report`는 꺼짐 문구, `review`·`recompute`는 그 문구를 출력, `hasPendingProposal` false

- [x] **Step 1: 실패하는 테스트 작성** (Task 8의 가짜 디스크·모델로 만든 실제 추적기, 가짜 `ask`)
  - 대기 없음 → `대기 중인 제안이 없어요.`, `ask`를 부르지 않음.
  - 질문 전에 본문을 출력한다: `<단계>단계 제안`, 서술, `근거`, `- <근거>` 줄(근거가 없으면 `근거` 줄도 없음). 질문은 header `관계`, question `<displayName>와의 사이가 달라진 것 같아요. 이제 이런 사이로 지낼까요?`, 선택지 `승인`·`다시 쓰기`·`나중에`.
  - 승인 → 디스크 확정에 들어가고 대기가 비며 `다음 세션부터 반영돼요` 출력. 저장 실패 → `승인을 저장하지 못했어요: <이유>`.
  - `다시 쓰기` → 모델 `request` null로 다시 만들고 새 서술로 같은 질문 반복, 이어서 승인하면 새 서술이 확정된다. 직접 쓴 글 `"좀 더 다정하게"` → 모델 `request`가 그 글, 디스크 대기의 `request`도 그 글. 다시 쓰기 실패 → `서술을 다시 쓰지 못했어요: <이유>`, 대기 그대로, 더 묻지 않음.
  - `나중에`, `undefined`(취소), `io.signal` abort → 대기 그대로, `제안은 그대로 두었어요. /relationship review로 다시 볼 수 있어요.`
  - recompute: 미리보기 출력 뒤 header `관계`, question `처음부터 다시 계산할까요?`, 선택지 `다시 계산`·`취소`. `다시 계산` → 디스크 스냅샷 교체와 `recomputed` 이력, `다시 계산했어요: <detail>` 출력. 저장 실패 → `다시 계산을 저장하지 못했어요: <이유>`. `취소`·`undefined` → 디스크 그대로, `다시 계산을 취소했어요.`
  - `report()` = `formatRelationshipReport({ file: tracker.current(), experiences: experiences() })`. `hasPendingProposal()`은 대기 유무.
  - `disabledRelationshipCommands("EACCES")`: `report()`와 `review`·`recompute` 출력이 `relationshipDisabledMessage("EACCES")`.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-relationship-review.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 고른 label이 아닌 답은 다시 쓰기 요청(공백뿐이면 `request` null). 승인할 때는 사용자가 본 제안 객체를 `approve`에 넘긴다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): /relationship review·recompute 흐름"`

---

### Task 12: 시작 조립

**Files:**
- Modify: `src/persona/bootstrap.ts`
- Test: `test/persona-bootstrap.test.ts`

**Interfaces:**
- Consumes: `loadRelationshipRules`·`loadRelationship`·`updateRelationship`·`globalRelationshipRulesPath`(Task 5), `createRelationshipTracker`(Task 8), `createStageProposalModel`·`stageTextFor`(Task 7), `createRelationshipCommands`·`disabledRelationshipCommands`·`PersonaRelationship`(Task 11), `MemoryRecorderDeps.onRecorded`(Task 6), `PersonaRelationshipDeps`(Task 10)
- Produces:
  - `OpenPersonaDeps.globalRulesPath?: string` — 기본값 `globalRelationshipRulesPath()`
  - `OpenPersonaResult = { ok: true; runtime: PersonaRuntime; relationship: PersonaRelationship } | { ok: false; message: string }`

- [x] **Step 1: 실패하는 테스트 작성** (기존 `deps(dir)` 도우미에 `globalRulesPath: join(dir, "relationship-rules.json")`을 더해 모든 테스트가 실제 설정을 읽지 않게 한다)
  - 관계 파일 없음 → 열리고, `systemAppend`에 `## 지금의 관계`가 없고, `relationship.report()`에 `친밀도 10`, 관계 파일이 생기지 않는다.
  - 1단계 스냅샷과 1단계 확정 서술이 있는 파일 → `systemAppend`에 그 서술.
  - 인격별 규칙 파일 `{ "experience": { "negativeFactor": 0.7 } }` + 기본 규칙으로 저장된 파일 → 연 뒤 디스크 이력 끝 `rulesChanged`·`experience.negativeFactor 0.5 → 0.7`, 수치 그대로.
  - 규칙 파일 경고가 `onWarning`으로 나온다.
  - 깨진 관계 파일 → `.broken`, 경고 `관계 파일이 깨져 새로 시작합니다`, 열림.
  - 관계 파일 경로가 디렉터리 → 경고 `관계 파일을 읽지 못해 이번 실행은 관계 없이 시작합니다: <이유>`, 열림, `report()`가 꺼짐 문구, `systemAppend`는 관계 없이 같다.
  - 대기 제안이 있는 파일 → `relationship.hasPendingProposal()` true.
  - 기억 따라잡기(기존 "커서 뒤에 대화가 남은 세션" 테스트 방식, 가짜 `queryFn`이 `intimacy: 3`인 경험을 돌려줌) → 기록이 끝나면 디스크 관계 파일 `entries`에 그 경험 id.
  - 기억 파일을 읽지 못하는 경로에서도 `relationship`이 붙어 있고 함께한 날이 기록된다(프롬프트 훅 한 번 뒤 `vi.waitFor`로 디스크 `togetherDays`를 기다린다. 저장은 훅이 기다리지 않는다).

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-bootstrap.test.ts` / Expected: FAIL

- [x] **Step 3: 구현**
  - `openRelationship(name, dir, deps, profile, experiences)`: 규칙 읽기(경고 전달) → `loadRelationship`(경고 전달, 던지면 꺼짐 경고와 `disabledRelationshipCommands`, 추적기 없음) → 추적기 생성(`update`는 `updateRelationship(name, rules, mutate, dir)`, `model`은 `createStageProposalModel(deps.queryFn, deps.env, deps.onCost)`) → `await tracker.start()`.
  - 기억 유무 두 경로 모두 `runtimeDeps.relationship = { snapshot, addTogetherDay, stageText: stageTextFor(tracker.current()) }`(추적기가 있을 때만). `experiences`는 기억이 있으면 기록기 `onChange`로 갱신되는 목록, 없으면 `[]`.
  - 기록기 `onRecorded: (added) => void tracker?.addExperiences(added)`.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 시작 때 관계 규칙·파일 읽기와 연결"`

---

### Task 13: 명령과 시작 명령

**Files:**
- Modify: `src/commands.ts`, `src/main.ts`
- Test: `test/commands.test.ts`, `test/main.test.ts`

**Interfaces:**
- Consumes: `PersonaRelationship`(Task 11), `NO_PERSONA_MESSAGE`(`condition/report.ts`), `OpenPersonaResult.relationship`(Task 12)
- Produces:
  - `COMMAND_NAMES`에 `"relationship"`
  - `CommandContext.relationship?: Pick<PersonaRelationship, "report" | "review" | "recompute">`
  - `main.ts`: `chooseStartupCommand(input: { pickResume: boolean; pendingProposal: boolean }): string | undefined`

- [x] **Step 1: 실패하는 테스트 작성**
  - `/relationship`·`/relationship review`·`/relationship recompute`, `relationship` 없음 → `NO_PERSONA_MESSAGE`.
  - `/relationship` → `report()` 문자열 출력. `/relationship review` → `review`가 `{ ask: askQuestions, print, signal }`로 불린다. 바쁠 때 → `BUSY_MESSAGE`. `askQuestions` 없음 → `이 화면에서는 관계 질문을 쓸 수 없습니다`. `recompute`도 같다. `/relationship foo` → `사용법: /relationship [review|recompute]`.
  - `HELP_TEXT`에 세 줄: `"  /relationship    인격과의 관계 수치·단계 (인격을 켰을 때)"`, `"  /relationship review     대기 중인 관계 단계 제안 보기"`, `"  /relationship recompute  관계를 지금 규칙으로 처음부터 다시 계산"`(`/condition-create` 줄 뒤).
  - `chooseStartupCommand`(Review Focus 5): `{ false, false }` → `undefined`, `{ false, true }` → `"/relationship review"`, `{ true, true }` → `"/resume"`, `{ true, false }` → `"/resume"`. `--resume <id>`는 `pickResume`가 아니므로 대기 제안이 있으면 `"/relationship review"`(`parseArgs(["--resume", "<id>"])`의 `pickResume`이 없음을 함께 단언).

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/commands.test.ts test/main.test.ts` / Expected: FAIL

- [x] **Step 3: 구현**
  - `runCommand`의 `"relationship"`: 인자 `""`·`review`·`recompute`·그 밖. `review`·`recompute`는 `runConditionCreate`처럼 바쁨·질문 가능 검사 뒤 `await`.
  - `main.ts`: `openPersona` 결과의 `relationship`을 들고 있다가 `commandContext`에 넣고(인격이 있을 때만), `startupCommand`는 `chooseStartupCommand({ pickResume: args.pickResume === true, pendingProposal: relationship?.hasPendingProposal() ?? false })`가 `undefined`가 아닐 때만 넘긴다. 고르기와 겹쳐도 대기 제안은 파일에 남으므로 따로 할 일이 없다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): /relationship 명령과 대기 제안 시작 명령"`

---

### Task 14: 문서와 실제 확인

**Files:**
- Modify: `CLAUDE.md`(구조 표·명령), `README.md`(명령·설정이 적혀 있으면), `docs/suberpowers/specs/2026-12-14-persona-relationship-design.md`(구현 중 바뀐 점: `tracker.ts`, 처리 순서, 내림 표시 등), 이 plan 체크박스, 인격 성장 진행 메모(홈 메모리 `claud3-persona-growth.md`가 가리키는 위치)

- [x] **Step 1: 문서 갱신** — `CLAUDE.md` 구조 표에 `src/persona/relationship/*`·`src/persona/fileLock.ts` 행, `recordPrompt.ts`·`recorder.ts`·`experience.ts`·`memoryStore.ts`·`runtime.ts`·`prompt.ts`·`bootstrap.ts`·`store.ts`·`commands.ts`·`main.ts` 설명 갱신. 규칙 파일 위치(`<configDir>/relationship-rules.json`, `<configDir>/personas/<이름>.relationship-rules.json`)를 README 설정 절에.
- [ ] **Step 2: 실제 확인 (사용자/controller 몫)** — `npm run dev -- --persona yuri`에서 `/relationship`(시작값 10·10, 0단계) → 프롬프트 한 번 뒤 `~/.config/claud3/personas/yuri.relationship.json`에 오늘 날짜 → 인격별 규칙 파일에 `{"dailyTogether": {"intimacy": 5}, "stages": [12, 45, 75]}` 같은 값을 넣고 다시 시작해 이력에 `rulesChanged` → 다음 날 또는 원장으로 1단계에 오르면 백그라운드 제안(실제 Haiku 한 번) → 다음 시작 때 `/relationship review`가 자동으로 뜨는지, 승인 뒤 그다음 세션 append에 서술이 들어가는지 확인한다. 확인 뒤 테스트용 규칙 파일은 지운다. 결과를 사용자에게 보고한다.
- [x] **Step 3: 최종 확인** — `npm test`, `npm run typecheck`, `npm run build` 모두 통과
- [x] **Step 4: Commit** — `git commit -m "docs(persona): 관계 수치 구현 반영"`
