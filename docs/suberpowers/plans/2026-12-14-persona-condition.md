# 인격 컨디션 Implementation Plan

> **agentic worker에게:** REQUIRED SUB-SKILL: 이 plan을 task 단위로 구현하려면 suberpower:subagent-driven-development(권장) 또는 suberpower:executing-plans를 사용하세요. Step은 추적을 위해 checkbox(`- [ ]`) 문법을 사용합니다.

**Goal:** 인격별 컨디션 시트(하루 리듬·요일·계절·연휴·주기·드문 사건)로 기분의 감쇠 기준점과 증가분 배율을 기울이고, 같은 이벤트 반복에 체감 감소를 걸어 포화를 막으며, `/condition`·`/condition-create` 명령을 더한다.

**Architecture:** `src/persona/condition/`에 순수 모듈(날짜, 시트 검증, 연휴, 상태·하루 굴림, 계산, 보고 문구)과 I/O 모듈(파일, 시트 생성)을 둔다. `mood.ts`는 `decay`에 기준점, `applyEvent`에 배율·반복 수를 매개변수로 받는다. 런타임이 매 진입점에서 하루 굴림과 컨디션 계산을 하고, 상태 블록 첫 줄에 `notable`을 붙인다.

**Tech Stack:** TypeScript, `@anthropic-ai/claude-agent-sdk`(`query`, hooks), vitest.

**Spec:** `docs/suberpowers/specs/2026-12-14-persona-condition-design.md` (기존 인격: `2026-11-05-persona-design.md`, 기억: `2026-11-19-persona-memory-design.md`)

## Global Constraints

- `--persona` 없이 실행하면 동작이 하나도 다르지 않다. 시트 없는 인격은 반복 체감 감소만 다르고 나머지(요일 stress 배율 포함)는 지금과 같다.
- 인격 파일(`PersonaProfile`), `validateProfile`, `--validate-persona`는 바꾸지 않는다(persona-lab 계약).
- 컨디션은 사용자 화면(패널·상태 줄·알림)에 내지 않는다. `/condition` 출력과 경고 문구만 예외다.
- 자동 테스트에서 실제 API를 호출하지 않는다. `queryFn`, 시계, 난수, 디렉터리를 주입한다.
- `any` 타입 금지. 외부 입력(`unknown`)은 검증해서 좁힌다.
- 사용자에게 보이는 문구는 한국어. spec에 적힌 문구는 글자 그대로 쓴다.
- 날짜 키는 로컬 시간 `YYYY-MM-DD`다(`localDateKey`).
- 수치는 모두 `src/persona/tuning.ts`에 둔다(spec 3.5 표의 값 그대로).
- 시트 Haiku 호출 옵션: `model: "claude-haiku-5-5"`, `tools: []`, `settingSources: []`, `persistSession: false`, `maxTurns: 3`, `maxBudgetUsd: SHEET_BUDGET_USD`, `outputFormat` JSON schema, `SHEET_TIMEOUT_MS` 시간 제한과 `io.signal`을 묶은 `abortController`.
- 인격 훅 안의 예외는 삼키고 대화를 막지 않는다.
- 파일 쓰기는 `writeJsonAtomically`.
- TDD: 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. 각 task 끝에 `npm test`와 `npm run typecheck`가 모두 통과해야 한다.

## Review Focus

1. 시트의 `daily` 구간이 `start === end` → 검증에서 거부한다(하루 종일인지 빈 구간인지 모호). Task 1.
2. 사용자 입력 없이 긴 자동 작업이 자정을 넘김(`PostToolUse`만 옴) → `onEvents`에서도 하루 굴림이 돌고, 다음 상태 블록이 새 날짜 기준이다. Task 8.
3. `config.json`의 `holidays`에 `"2026-02-30"`, `"20261224"`, 숫자 같은 값 → 그 값만 경고하고 버리며, 나머지 날짜와 `permissionMode`는 그대로 쓴다. Task 6.
4. 시계가 거꾸로 감(`rolledOn`이 오늘보다 뒤) → 굴리지 않고, 활성 사건은 날짜 비교로만 판정해 계산이 깨지지 않는다. Task 3.
5. 다른 인격의 시트를 복사해 둠(`persona` 필드 불일치) → 경고 한 번, 컨디션 없이 연다. 파일은 건드리지 않는다. Task 6.

---

## File Structure

| 파일 | 책임 |
|---|---|
| Create `src/persona/condition/dates.ts` | 로컬 날짜 키, 날짜 더하기·차이 (순수) |
| Create `src/persona/condition/sheet.ts` | 시트 타입·검증, 초안 JSON schema (순수) |
| Create `src/persona/condition/holidays.ts` | 내장 공휴일 표, 연휴 묶음 판정 (순수) |
| Create `src/persona/condition/state.ts` | 상태 타입·검증, 하루 굴림, 하루 요약, 무리 점수 (순수) |
| Create `src/persona/condition/compute.ts` | 컨디션 계산과 `notable`·`sources` 문구 (순수) |
| Create `src/persona/condition/report.ts` | `/condition` 출력 문구 (순수) |
| Create `src/persona/condition/store.ts` | 시트·상태 파일 읽기/쓰기/지우기 |
| Create `src/persona/condition/create.ts` | `/condition-create` 흐름 |
| Modify `src/persona/tuning.ts` | 컨디션 수치 |
| Modify `src/persona/mood.ts` | 기준점 감쇠, 배율·반복 체감, 요일 배율 제거 |
| Modify `src/persona/store.ts` | 인격 목록에서 컨디션 파일 제외 |
| Modify `src/userConfig.ts` | `holidays` |
| Modify `src/persona/prompt.ts` | 상태 블록 첫 줄 `notable` |
| Modify `src/persona/runtime.ts` | 굴림·계산·반복 창·하루 요약·상태 저장, `setConditionSheet`, `conditionReport` |
| Modify `src/persona/bootstrap.ts`, `src/main.ts` | 시트·상태·연휴 읽기, 명령 연결 |
| Modify `src/commands.ts` | `/condition`, `/condition-create`, `HELP_TEXT` |
| Tests | `test/persona-condition-dates.test.ts`, `-sheet`, `-holidays`, `-state`, `-compute`, `-report`, `-store`, `-create` (모두 `test/persona-condition-*.test.ts`), 기존 `persona-mood`·`persona-prompt`·`persona-runtime`·`persona-bootstrap`·`persona-store`·`userConfig`·`commands` 테스트 |

---

### Task 1: 수치, 날짜, 시트 검증

**Files:**
- Modify: `src/persona/tuning.ts`
- Create: `src/persona/condition/dates.ts`, `src/persona/condition/sheet.ts`
- Test: `test/persona-condition-dates.test.ts`, `test/persona-condition-sheet.test.ts`

**Interfaces:**
- Produces:
  - `tuning.ts`: `CONDITION_BASELINE_LIMIT = 40`, `CONDITION_GAIN_RANGE = [0.5, 2] as const`, `OVERWORK_WINDOW_DAYS = 7`, `OVERWORK_AFTER_HOURS_TURNS = 10`, `OVERWORK_STRESS = 60`, `RARE_EVENT_COOLDOWN_DAYS = 7`, `REPEAT_WINDOW_MS = 30 * MINUTE_MS`, `REPEAT_DAMPING = 0.5`, `SHEET_BUDGET_USD = 0.1`, `SHEET_TIMEOUT_MS = 60_000`
  - `dates.ts`: `localDateKey(date: Date): string`, `addDays(key: string, days: number): string`, `daysBetween(from: string, to: string): number`(to − from, 정수), `weekdayOf(key: string): number`(0 일 ~ 6 토)
  - `sheet.ts`: `ConditionEffect`, `DailyWindow { start; end; effect }`, `SeasonSpec { months; effect }`, `CycleSpec { periodDays; amplitude }`, `RareEventSpec { id; label; dailyChance; overworkFactor; durationDays: [number, number]; effect }`, `ConditionSheetDraft`(시트에서 `version`·`persona`·`createdAt`을 뺀 것), `ConditionSheet`(spec 3.2)
  - `type SheetValidation<T> = { ok: true; value: T } | { ok: false; issues: string[] }`
  - `validateConditionSheetDraft(value: unknown): SheetValidation<ConditionSheetDraft>`, `validateConditionSheet(value: unknown): SheetValidation<ConditionSheet>`
  - `CONDITION_SHEET_DRAFT_SCHEMA: Record<string, unknown>`(초안 JSON schema, `weekdays`는 `"0"`~`"6"` 속성)

- [x] **Step 1: 실패하는 테스트 작성**
  - dates: `localDateKey(new Date(2026, 11, 14, 23, 59))` → `"2026-12-14"`; `addDays("2026-12-31", 1)` → `"2027-01-01"`; `addDays("2027-03-01", -1)` → `"2027-02-28"`; `daysBetween("2026-12-14", "2027-01-02")` → `19`; `weekdayOf("2026-12-14")` → `1`.
  - sheet: 정상 시트 하나(모든 항목 사용)가 `ok: true`이고 값이 같다. 빈 배열·빈 객체만 있는 시트도 `ok: true`.
  - 거부(`ok: false`, issue 문자열에 경로 포함): 기준점 축 41 → `"daily[0].effect.baseline.stress"` 포함; `stressGain` 2.1; `dailyChance` 0.25; `durationDays` `[3, 2]`와 `[0, 1]`과 `[1, 8]`; `rareEvents` 6개; `cycles` 3개; `daily` 7개; `seasons` 5개; `months`에 13; `periodDays` 1; 진폭 21; `label` 21자; `id` `"Cold"`; `daily` `start: "25:00"`; `daily` `start === end`(Review Focus 1); `weekdays`에 `"7"`; `version` 2; `createdAt` 날짜가 아님; 루트가 배열.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-condition-dates.test.ts test/persona-condition-sheet.test.ts` / Expected: FAIL(모듈 없음)

- [x] **Step 3: 구현** — 검증은 `isRecord`(`guards.ts`)로 좁히며 모든 issue를 모아 돌려준다. 문자열 길이는 `charCount`(`text.ts`). 시간은 `^([01]\d|2[0-3]):[0-5]\d$`, `id`는 `^[a-z0-9-]{1,32}$`. `validateConditionSheet`는 래퍼 필드를 검사한 뒤 나머지를 `validateConditionSheetDraft`로 넘긴다. 날짜 계산은 키를 `Date.UTC`로 바꿔 해서 서머타임 영향을 받지 않게 한다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git add src/persona/tuning.ts src/persona/condition test/persona-condition-*.test.ts && git commit -m "feat(persona): 컨디션 수치·날짜·시트 검증"`

---

### Task 2: 연휴 표와 묶음 판정

**Files:**
- Create: `src/persona/condition/holidays.ts`
- Test: `test/persona-condition-holidays.test.ts`

**Interfaces:**
- Consumes: `addDays`, `weekdayOf`(Task 1)
- Produces:
  - `interface Holiday { date: string; name: string }`
  - `BUILTIN_HOLIDAYS: readonly Holiday[]` — spec 부록 표 전체. 대체공휴일도 원래 이름("설날", "개천절" 등), 2028-10-03은 "추석"과 "개천절" 두 항목
  - `FIXED_HOLIDAYS: readonly { monthDay: string; name: string }[]` — `01-01 신정, 03-01 삼일절, 05-01 노동절, 05-05 어린이날, 06-06 현충일, 07-17 제헌절, 08-15 광복절, 10-03 개천절, 10-09 한글날, 12-25 크리스마스`
  - `holidayNames(date: string, extra: readonly string[]): string[]` — 그 날의 공휴일 이름들. 2026~2030은 내장 표, 그 밖의 해는 고정일, `extra`에 있으면 `"휴가"` 추가
  - `type HolidayPhase = { phase: "eve" | "day" | "after"; name: string }`
  - `holidayPhase(today: string, extra: readonly string[]): HolidayPhase | null`

- [x] **Step 1: 실패하는 테스트 작성**
  - `holidayPhase("2026-09-25", [])` → `{ phase: "day", name: "추석" }`; `"2026-09-27"`(일, 묶음 9/24~27 안) → day 추석; `"2026-09-23"` → eve 추석; `"2026-09-28"` → after 추석.
  - 2027 설: `"2027-02-05"`(금) → eve 설날(묶음 2/6~2/9); `"2027-02-10"` → after 설날.
  - 2028-10-03 → day 추석(설날·추석 우선); `"2028-10-05"` → day 추석(대체공휴일); `"2028-10-06"`(금) → eve 한글날. 추석 묶음(9/30~10/5)의 다음 날이면서 한글날 묶음(10/7~10/9)의 전날이라 eve가 이긴다.
  - 평범한 날: `"2026-12-14"` → `null`; 그냥 주말 `"2026-12-12"` → `null`.
  - 개인 휴가: `holidayPhase("2026-12-24", ["2026-12-24"])` → day `"휴가"`, 12/24~27이 크리스마스와 한 묶음이라 이름 규칙(설날·추석이 없으면 첫 공휴일)으로 `"휴가"`.
  - 고정일: `holidayNames("2031-10-09", [])` → `["한글날"]`; `holidayNames("2031-02-01", [])` → `[]`(음력 명절 없음).
  - 우선순위: day > eve > after. `"2026-10-08"`(목, 10/5 대체공휴일 묶음의 after가 아님, 10/9 한글날 묶음의 eve) → eve 한글날. `"2026-10-06"` → after 개천절.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-condition-holidays.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 묶음: 오늘(또는 내일·어제)에서 앞뒤로 "공휴일이거나 토·일"인 날을 이어 붙이고(최대 14일), 그 안에 공휴일이 하나 이상 있어야 묶음이다. 이름은 묶음 안 이름 중 "설날"·"추석"이 있으면 그것, 없으면 날짜순 첫 이름.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 내장 공휴일 표와 연휴 묶음 판정"`

---

### Task 3: 컨디션 상태와 하루 굴림

**Files:**
- Create: `src/persona/condition/state.ts`
- Test: `test/persona-condition-state.test.ts`

**Interfaces:**
- Consumes: `ConditionSheet`, `RareEventSpec`(Task 1), `addDays`, `daysBetween`(Task 1)
- Produces:
  - `interface DaySummary { date: string; afterHoursTurns: number; maxStress: number }`
  - `interface ActiveEvent { id: string; startOn: string; endOn: string }`
  - `interface ConditionState`(spec 3.3)
  - `initialConditionState(): ConditionState`
  - `parseConditionState(value: unknown): ConditionState | undefined`
  - `isOverworkDay(day: DaySummary): boolean`
  - `overworkScore(state: ConditionState, today: string): number` — 오늘을 뺀 최근 7일 중 무리한 날 ÷ 7
  - `rollDay(sheet: ConditionSheet, state: ConditionState, today: string, random: () => number): ConditionState` — 굴릴 필요가 없으면 같은 객체를 돌려준다
  - `recordUserTurn(state: ConditionState, today: string, afterHours: boolean): ConditionState`
  - `recordStress(state: ConditionState, today: string, stress: number): ConditionState`

- [x] **Step 1: 실패하는 테스트 작성** (시트는 `rareEvents: [{ id: "cold", label: "감기", dailyChance: 0.1, overworkFactor: 2, durationDays: [2, 4], effect: {} }]`)
  - 처음 굴림: `random`이 `[0.05, 0.5]`를 차례로 돌려주면 `activeEvent` `{ id: "cold", startOn: today, endOn: today + 2 }`(기간 = `2 + floor(0.5 × 3)` = 3일), `rolledOn: today`.
  - 확률 경계: `random` 0.1 → 안 걸림(확률 0.1, `random < 확률`일 때 걸림).
  - 무리 가중: 최근 7일 중 무리한 날 7일(`afterHoursTurns: 10`) → 확률 0.3. `random` 0.29 → 걸림.
  - `isOverworkDay`: `afterHoursTurns` 10 → true, 9·`maxStress` 59 → false, `maxStress` 60 → true.
  - `overworkScore`는 오늘 요약을 세지 않는다.
  - 같은 날 두 번째 호출 → 같은 객체(`toBe`).
  - 시계가 거꾸로 감: `rolledOn: "2026-12-15"`, today `"2026-12-14"` → 같은 객체(Review Focus 4).
  - 기간 끝: `endOn: "2026-12-13"`, today 14 → `activeEvent: null`, `lastEventEndOn: "2026-12-13"`. 같은 날 쿨다운이라 새로 굴리지 않는다(`random` 0 이어도).
  - 쿨다운: `lastEventEndOn` + 7일까지 굴리지 않고, + 8일째부터 굴린다.
  - 시트에 없는 `id`의 활성 사건 → 지운다.
  - 진행 중 사건이 있으면 굴리지 않는다. 밀린 날을 소급하지 않는다(`rolledOn` 10일 전, 안 걸리는 값 → `random`은 사건 하나당 한 번, 오늘 몫만 불림).
  - 사건 두 개 모두 걸릴 값이면 시트 순서상 첫 사건만 시작한다.
  - `recordUserTurn`: 오늘 요약 생성·증가, `afterHours: false`면 0 유지. 8일 넘은 요약(`date < today − 8`) 제거.
  - `recordStress`: 더 큰 값만 반영.
  - `parseConditionState`: 정상 → 같은 값, 필드 누락·타입 오류 → `undefined`.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-condition-state.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 굴림 순서는 spec 4.2. 기간 = `min + floor(random() × (max − min + 1))`. 굴릴 날인지 판단: `rolledOn === null || rolledOn < today`(문자열 비교).

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 컨디션 상태와 하루 굴림"`

---

### Task 4: 컨디션 계산

**Files:**
- Create: `src/persona/condition/compute.ts`
- Test: `test/persona-condition-compute.test.ts`

**Interfaces:**
- Consumes: Task 1~3의 타입, `holidayPhase`, `localDateKey`, `daysBetween`, `WEEKDAY_STRESS_MULTIPLIERS`
- Produces:
  - `interface Condition`(spec 3.4)
  - `interface ConditionInput { sheet: ConditionSheet | null; state: ConditionState; now: Date; extraHolidays: readonly string[] }`
  - `computeCondition(input: ConditionInput): Condition`
  - `noCondition(now: Date): Condition` — 시트 없음과 같은 값(예외 대체용)

- [x] **Step 1: 실패하는 테스트 작성**
  - 시트 없음: 월요일 → `{ baseline: {0,0}, stressGain: 1.2, dopamineGain: 1, notable: [], sources: [] }`, 금요일 → 0.8, 수요일 → 1.
  - 시트가 있으면 시트에 `weekdays`가 없어도 요일 기본 배율을 쓰지 않는다(수요일과 월요일 모두 1).
  - 합치기: `daily`(06:00~10:00, baseline `{5, -10}`, `stressGain` 1.5) + `weekdays["1"]`(baseline `{10, 0}`, `stressGain` 1.5) at 월 08:00 → baseline `{15, -10}`, `stressGain` 2.25 → 잘려서 2.
  - 기준점 잘라내기: 합 50 → 40, −50 → −40. 배율 0.3 → 0.5.
  - 자정 넘는 `daily` 22:00~02:00: 23:30·01:00은 해당, 02:00·21:59는 아님.
  - `seasons`: `months: [12, 1, 2]`, 12월이면 해당.
  - 주기: `createdAt` 2026-12-01, `periodDays: 28`, 진폭 `{10, 0}` → 12-08(7일, sin(π/2)) stress 기준점 10, 12-15(14일) 약 0(`toBeCloseTo(0)`).
  - 활성 사건: `startOn` 12-13, today 12-14 → `notable: ["감기 2일째"]`, 효과가 합쳐진다. 시트에 없는 `id` → 무시.
  - 연휴: 2026-09-23 → `notable`에 `"내일부터 추석 연휴"`, 09-25 → `"추석 연휴"`, 09-28 → `"추석 연휴 끝"`. 시트에 `holidays.eve`가 없어도 `notable`은 붙는다(문구는 사실). 효과는 있을 때만.
  - `notable` 순서: 드문 사건, 연휴.
  - `sources`: 월 08:00, 위 `daily`·`weekdays`, 12월 season, 주기 → `["06:00~10:00 시간대", "월요일", "12·1·2월", "주기 상승 구간"]`. 주기는 `cos(2π × d / periodDays) >= 0`이면 "상승", 아니면 "하강".

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-condition-compute.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — spec 4.1. 요일 이름은 `["일요일", "월요일", …, "토요일"]`.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 컨디션 계산"`

---

### Task 5: 기분 계산에 기준점·배율·반복 체감

**Files:**
- Modify: `src/persona/mood.ts`
- Test: `test/persona-mood.test.ts`

**Interfaces:**
- Produces:
  - `interface MoodBaseline { stress: number; dopamine: number }`, `ZERO_BASELINE: MoodBaseline`
  - `decay(state: MoodState, now: Date, baseline: MoodBaseline = ZERO_BASELINE): MoodState`
  - `interface EventModifiers { stressGain: number; dopamineGain: number; repeatCount: number }`, `NO_MODIFIERS: EventModifiers`(`{1, 1, 0}`)
  - `applyEvent(state, event, profile, now, modifiers: EventModifiers = NO_MODIFIERS): MoodState`
  - `DAMPED_EVENT_KINDS: ReadonlySet<MoodEventKind>` — `toolSuccess`, `testPassed`, `praise`, `slowTurn`, `memoryPressure`, `cpuBusy`
  - `repeatFactor(repeatCount: number): number` — `1 / (1 + REPEAT_DAMPING × repeatCount)`

- [x] **Step 1: 실패하는 테스트 작성 / 기존 테스트 고치기**
  - 기존 요일 배율 테스트(월 1.2, 금 0.8)는 `modifiers`의 `stressGain`으로 같은 값을 넘기는 테스트로 바꾼다. 요일 자체는 Task 4가 맡는다.
  - `applyEvent`에 `modifiers`를 안 넘기면 월요일이어도 배율 1이다.
  - 기준점 감쇠: stress 50, baseline stress 20, 30분 → 35. stress 0, baseline 20, 30분 → 10. dopamine −40, baseline −20, 15분 → −30. 시계가 거꾸로 가면 변화 없음(기존과 같음).
  - 배율은 증가분에만: `insult`(stress +10) `stressGain` 1.5 → +15. `praise`(stress −4) `stressGain` 1.5 → −4. `praise` dopamine +8 `dopamineGain` 0.5 → +4(커플링 전).
  - 반복 체감: `testPassed`(stress −3, dopamine +6), `repeatCount` 2 → 배율 0.5 → stress −1.5, dopamine `3 − 0.3 × (−1.5)` = 3.45. `repeatFactor(0)` 1, `repeatFactor(2)` 0.5.
  - 계산 순서: `insult`, 민감도 3(×1), `stressGain` 2, `repeatCount` 2 → stress 10 × 2 × 0.5 = 10, dopamine −5 × 0.5 − 0.3 × 10 = −5.5. 대상 여부는 런타임이 판단하므로 이 함수는 넘긴 `repeatCount`를 그대로 쓴다.
  - `DAMPED_EVENT_KINDS`에 `toolFailure`·`insult`·`repeatedPrompt`·`userAction`·`recall`·`afterHours`가 없다.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-mood.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — 순서: 기본 변화량(연속 실패 가산) → 민감도 → 축별로 값이 양수면 `Gain` 곱 → 두 축에 `repeatFactor` 곱 → 커플링 → 범위·업무 시간 상한. `WEEKDAY_STRESS_MULTIPLIERS` import를 지운다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS. `test/persona-runtime.test.ts`가 요일 배율에 기대던 곳이 깨지면 Task 8에서 고친다고 적지 말고 여기서 기대값을 고친다(런타임은 아직 `modifiers`를 넘기지 않는다). `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 기분 감쇠 기준점과 증가분 배율·반복 체감"`

---

### Task 6: 파일과 설정

**Files:**
- Create: `src/persona/condition/store.ts`
- Modify: `src/persona/store.ts`, `src/userConfig.ts`
- Test: `test/persona-condition-store.test.ts`, `test/persona-store.test.ts`, `test/userConfig.test.ts`

**Interfaces:**
- Consumes: `validateConditionSheet`(Task 1), `parseConditionState`·`initialConditionState`(Task 3), `writeJsonAtomically`·`isMissingFile`·`personasDir`
- Produces:
  - `conditionSheetPath(name: string, dir?: string): string`(`<이름>.condition-sheet.json`), `conditionStatePath(name: string, dir?: string): string`(`<이름>.condition-state.json`)
  - `loadConditionSheet(name: string, dir?: string): Promise<{ sheet: ConditionSheet | null; warning?: string }>`
  - `saveConditionSheet(sheet: ConditionSheet, dir?: string): Promise<string>`(경로 반환)
  - `loadConditionState(name: string, dir?: string): Promise<{ state: ConditionState; warning?: string }>`
  - `saveConditionState(name: string, state: ConditionState, dir?: string): Promise<void>`
  - `deleteConditionState(name: string, dir?: string): Promise<void>`(없으면 조용히)
  - `UserConfig.holidays?: string[]`

- [x] **Step 1: 실패하는 테스트 작성** (임시 디렉터리)
  - 시트 없음 → `{ sheet: null }`, `warning` 없음.
  - 시트 JSON 깨짐, 검증 실패, `persona` 불일치(Review Focus 5) → `sheet: null`, `warning`이 `"컨디션 시트를 읽지 못해 컨디션 없이 시작해요: "`로 시작, 파일은 그대로 있다.
  - 저장 후 읽기 → 같은 시트.
  - 상태 없음 → `initialConditionState()`. 깨짐 → `.broken`으로 옮겨지고 `warning: "컨디션 상태 파일이 깨져 새로 시작합니다"`.
  - `deleteConditionState`: 있으면 지우고, 없어도 예외 없음.
  - `listPersonas`가 `yuri.condition-sheet.json`·`yuri.condition-state.json`을 인격으로 세지 않는다.
  - `readUserConfig`: `{"holidays": ["2026-12-24", "2026-02-30", "20261224", 5], "permissionMode": "plan"}` → `holidays: ["2026-12-24"]`, `permissionMode: "plan"`, 경고 3개(각각 `holidays의 날짜 형식이 아닙니다: <값>` 포함). `holidays`가 배열이 아니면 `holidays는 날짜 문자열 배열이어야 합니다` 경고 하나. `holidays`만 있고 `permissionMode`가 없어도 읽는다(Review Focus 3).

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-condition-store.test.ts test/persona-store.test.ts test/userConfig.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — `store.ts`의 `COMPANION_SUFFIXES`에 두 접미사를 더한다. 날짜 검증은 형식 `^\d{4}-\d{2}-\d{2}$`와 실제 날짜(`Date.UTC` 왕복이 같은 키)를 함께 본다. `readUserConfig`는 `permissionMode`·`holidays`를 따로 읽어 합치는 구조로 바꾼다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 컨디션 파일 읽기·저장과 개인 휴가 설정"`

---

### Task 7: 상태 블록과 `/condition` 문구

**Files:**
- Modify: `src/persona/prompt.ts`
- Create: `src/persona/condition/report.ts`
- Test: `test/persona-prompt.test.ts`, `test/persona-condition-report.test.ts`

**Interfaces:**
- Consumes: `Condition`(Task 4), `ConditionState`·`overworkScore`·`isOverworkDay`(Task 3), `ConditionSheet`
- Produces:
  - `TurnReport.notable: readonly string[]`
  - `formatConditionReport(input: { sheet: ConditionSheet | null; state: ConditionState; condition: Condition; today: string }): string`
  - `NO_SHEET_MESSAGE = "컨디션 시트가 없어요. /condition-create로 만들 수 있어요."`, `NO_PERSONA_MESSAGE = "인격을 켜고(--persona) 실행했을 때만 쓸 수 있어요."`

- [x] **Step 1: 실패하는 테스트 작성**
  - 평온 + `notable: ["감기 2일째"]` → 첫 줄 `[유리 상태] 방향: 평온 · 감기 2일째. stress +5, dopamine −3.`(값은 테스트 상태에 맞춘 `signed` 결과).
  - 보통 + 두 개 → `…, 세기: 보통 · 감기 2일째, 추석 연휴. stress …`.
  - `notable: []` → 첫 줄이 지금과 글자 하나 다르지 않다(기존 테스트 그대로 통과).
  - 보고: 시트 없음 → `NO_SHEET_MESSAGE`.
  - 보고: 감기(12-13~12-16), today 12-14, baseline `{18, -22}`, gains 1.5·0.8, sources 4개, 무리한 날 2일 →
    ```
    오늘 컨디션
      감기 4일 중 2일째 (12-16까지)
      기준점 stress +18, dopamine −22 · 증가 배율 stress ×1.5, dopamine ×0.8
      반영: 월요일, 겨울, 아침 시간대, 주기 상승 구간
      최근 7일 무리한 날 2일
    ```
    (`sources`는 테스트에서 직접 준 값이다.)
  - 활성 사건이 없으면 사건 줄이 없다. 연휴 `notable`은 사건 줄 자리에 한 줄씩 나온다. `sources`가 비면 `반영: 없음`. 배율은 소수 둘째 자리까지, 뒤의 0은 뺀다(`×2`, `×1.25`). 기준점은 반올림 정수.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-prompt.test.ts test/persona-condition-report.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — `headline`의 방향 부분 끝(마침표 앞)에 `` ` · ${notable.join(", ")}` ``를 붙인다. 보고의 음수 부호는 `prompt.ts`의 `signed`와 같은 `−`를 쓴다(필요하면 `signed`를 export).

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 상태 블록 컨디션 표시와 /condition 문구"`

---

### Task 8: 런타임 연결

**Files:**
- Modify: `src/persona/runtime.ts`
- Test: `test/persona-runtime.test.ts`

**Interfaces:**
- Consumes: `computeCondition`·`noCondition`(Task 4), `rollDay`·`recordUserTurn`·`recordStress`·`initialConditionState`(Task 3), `localDateKey`(Task 1), `decay`·`applyEvent`·`DAMPED_EVENT_KINDS`·`isWorkTime`(Task 5), `formatConditionReport`(Task 7)
- Produces:
  - `interface PersonaConditionDeps { sheet: ConditionSheet | null; initialState: ConditionState; saveState: (state: ConditionState) => Promise<void>; extraHolidays: readonly string[]; random: () => number }`
  - `PersonaRuntimeDeps.condition?: PersonaConditionDeps` — 없으면 `{ sheet: null, initialState: initialConditionState(), saveState: 저장 안 함, extraHolidays: [], random: Math.random }`과 같다
  - `PersonaRuntime.setConditionSheet(sheet: ConditionSheet): void` — 시트를 바꾸고 상태를 `initialConditionState()`로 되돌린다(파일은 만든 쪽이 지운다) (2026-12-14 이후: Promise를 돌려줌, 직렬화 안에서 처리)
  - `PersonaRuntime.conditionReport(): string` — 지금 시각 기준 `formatConditionReport` (2026-12-14 이후: `Promise<string>`을 돌려줌, 직렬화 안에서 굴림·저장 후 보고)

- [x] **Step 1: 실패하는 테스트 작성** (가짜 시계, 고정 난수, 기존 테스트 도우미)
  - 시트 없음 + `condition` 없음: 월요일 `insult` stress 증가에 1.2가 붙는다(지금과 같음).
  - 반복 체감: 같은 시각대에 `PostToolUse` 성공 테스트 명령(`testPassed`) 세 번 → 세 번째 dopamine 증가가 첫 번째의 0.5배. 31분 뒤에는 다시 1배. `toolFailure` 세 번은 체감 없음(연속 가산만).
  - 기준점: 시트 `weekdays["1"]` baseline stress 20, 기분 0에서 30분 뒤 프롬프트 → 상태의 stress 10(감쇠 후, 이벤트 없는 기계 입력으로 확인).
  - 하루 굴림: `rareEvents` 감기, `random` 0 → 첫 프롬프트의 상태 블록 첫 줄에 `· 감기 1일째`, `saveState`가 `activeEvent`를 가진 상태로 불린다.
  - 자정 넘김(Review Focus 2): 23:50 프롬프트(감기 1일째) → 00:10 `PostToolUse`만 → 00:20 프롬프트 첫 줄 `감기 2일째`, 굴림은 `onEvents`에서 이미 일어나 `rolledOn`이 새 날짜.
  - 하루 요약: 업무 시간 밖 사용자 프롬프트 → `afterHoursTurns` 1, 기계 입력(source가 사용자 아님)은 세지 않는다. 기분 갱신 뒤 `maxStress` 반영.
  - 시트 없으면 `saveState`를 부르지 않는다.
  - 컨디션 계산 예외(시트에 잘못된 값을 강제로 넣어 `computeCondition`이 던지게 하거나 `random`이 던지게 함) → 경고 한 번(`인격 컨디션 계산 오류: …`), 턴은 정상, 그 턴은 시트 없음 값.
  - `setConditionSheet` 뒤 다음 프롬프트부터 새 시트 효과, 상태가 비워져 그날 다시 굴린다.
  - `conditionReport()`: 시트 없음 → `NO_SHEET_MESSAGE`.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-runtime.test.ts` / Expected: FAIL

- [x] **Step 3: 구현**
  - `refreshCondition(now): Condition`: 시트가 있으면 `rollDay`(바뀌면 저장 표시) 후 `computeCondition`. 예외는 잡아서 경고(런타임당 한 번)하고 `noCondition(now)`.
  - `onPrompt`·`onEvents`: `refreshCondition` → `decay(state, now, condition.baseline)` → `apply(events, now, condition)`.
  - `apply`: 이벤트마다 `repeatCount` = `DAMPED_EVENT_KINDS`에 있으면 그 종류의 최근 `REPEAT_WINDOW_MS` 안 적용 시각 수, 아니면 0. 적용 후 시각을 더한다. 시각 목록은 `Map<MoodEventKind, number[]>`로 메모리에만.
  - 사용자 프롬프트면 `recordUserTurn(…, !isWorkTime(profile.workHours, now))`. `workHours`가 `null`이면 `afterHours: false`. 기분이 바뀐 뒤 `recordStress`.
  - `commit`: 시트가 있고 상태가 바뀌었으면 `saveState`도 부른다.
  - `buildTurnContext`에 `notable: condition.notable`.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 런타임에 컨디션과 반복 체감 연결"`

---

### Task 9: 시작 조립

**Files:**
- Modify: `src/persona/bootstrap.ts`, `src/main.ts`
- Test: `test/persona-bootstrap.test.ts`

**Interfaces:**
- Consumes: `loadConditionSheet`·`loadConditionState`·`saveConditionState`(Task 6), `PersonaConditionDeps`(Task 8), `UserConfig.holidays`(Task 6)
- Produces: `OpenPersonaDeps.extraHolidays?: readonly string[]`, `OpenPersonaDeps.random?: () => number`

- [x] **Step 1: 실패하는 테스트 작성** (임시 디렉터리, 가짜 `queryFn`)
  - 시트·상태가 있으면 런타임의 `conditionReport()`에 사건 줄이 나온다.
  - 깨진 시트 → `onWarning`이 시트 경고로 한 번 불리고 인격은 열린다(`ok: true`).
  - 깨진 상태 → `.broken` 경고, 인격은 열린다.
  - 기억 파일을 읽지 못하는 경로(기존 테스트)에서도 컨디션은 붙어 있다.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-bootstrap.test.ts` / Expected: FAIL

- [x] **Step 3: 구현** — `openPersona`가 시트·상태를 읽어 `runtimeDeps.condition`에 넣는다(기억 유무 두 경로 모두). `main.ts`는 `extraHolidays: userConfig.holidays ?? []`를 넘긴다.

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): 시작 때 컨디션 시트·상태 읽기"`

---

### Task 10: `/condition`·`/condition-create`

**Files:**
- Create: `src/persona/condition/create.ts`
- Modify: `src/commands.ts`, `src/main.ts`
- Test: `test/persona-condition-create.test.ts`, `test/commands.test.ts`

**Interfaces:**
- Consumes: `runStructuredQuery`·`OneShotQueryError`, `loadProfile`, `validateConditionSheetDraft`·`CONDITION_SHEET_DRAFT_SCHEMA`(Task 1), `saveConditionSheet`·`conditionSheetPath`·`deleteConditionState`(Task 6), `PersonaCreateIo`, `NO_PERSONA_MESSAGE`(Task 7)
- Produces:
  - `interface ConditionCreateDeps { queryFn: OneShotQueryFn; env: Record<string, string | undefined>; onCost: (usd: number) => void; clock: () => Date; dir?: string; onSaved?: (sheet: ConditionSheet) => void }` (2026-12-14 이후: `onSaved`는 Promise를 돌려주고 create가 기다림, 실패하면 `런타임 반영 실패: <이유>` 출력)
  - `buildSheetPrompt(profile: PersonaProfile, request?: string): string`
  - `summarizeSheet(sheet: ConditionSheetDraft): string`
  - `createConditionSheet(name: string, io: PersonaCreateIo, deps: ConditionCreateDeps): Promise<void>`
  - `CommandContext.showCondition?: () => string`, `CommandContext.currentPersonaName?: string`, `CommandContext.createConditionSheet?: (name: string, io: PersonaCreateIo) => Promise<void>`
  - `COMMAND_NAMES`에 `"condition"`, `"condition-create"`

- [x] **Step 1: 실패하는 테스트 작성** (가짜 `queryFn`이 `result` 메시지로 `structured_output` 초안을 돌려줌, 가짜 `ask`)
  - 프롬프트: `buildSheetPrompt`에 인격 이름·`displayName`·성격 항목·민감도·업무 시간과 범위 문구(`dailyChance는 0~0.2`, `연휴 날짜는 만들지 말고`)가 들어 있다. `request`가 있으면 `사용자 요청: <request>` 줄이 붙는다.
  - 저장: 답 `"저장"` → 파일이 생기고 `persona`·`version: 1`·`createdAt`(시계 값)이 붙는다. `onSaved`가 불리고 `컨디션 시트를 저장했어요: <경로>` 출력. 상태 파일이 있었으면 지워진다.
  - 다시 만들기: 첫 답 `"다시 만들기"` → `queryFn` 두 번째 호출. 첫 답이 직접 쓴 글 `"감기 말고 두통으로"` → 두 번째 프롬프트에 `사용자 요청: 감기 말고 두통으로`.
  - 취소: 답 `"취소"` 또는 `undefined` → `컨디션 시트 만들기를 취소했어요`, 파일 없음.
  - 덮어쓰기: 시트가 이미 있으면 저장 전에 `"이미 있는 시트를 덮어쓸까요?"`(덮어쓰기/취소)를 묻고, 취소면 기존 파일 그대로.
  - 검증 실패 재시도: 첫 출력이 범위 밖, 두 번째 정상 → 정상 진행. 두 번 다 실패 → `시트 초안을 만들지 못했어요: <첫 issue>`. `OneShotQueryError` → `시트 초안을 만들지 못했어요: <subtype>`, 비용은 `onCost`로.
  - 인격 없음 → `인격 "<이름>"을 찾을 수 없어요.`
  - 요약: `summarizeSheet`가 드문 사건마다 `- 감기: 하루 10%, 2~4일, 무리하면 최대 3배` 형식 줄을 낸다(최대 배수 = `1 + overworkFactor`). 시간대·요일·계절·연휴는 항목이 있을 때만 한 줄씩(`시간대: 06:00~10:00`, `요일: 월·금`, `계절: 12·1·2월`, `연휴: 전날·당일·다음 날`).
  - `io.signal` abort → 취소 문구, 파일 없음.
  - commands: `/condition` + `showCondition` 있음 → 그 문자열 출력. 없음 → `NO_PERSONA_MESSAGE`. `/condition-create` 인자 없음 + `currentPersonaName: "yuri"` → `createConditionSheet("yuri", …)`. 둘 다 없음 → `사용법: /condition-create [이름] (인격을 켜고 실행했다면 생략 가능)`. 바쁠 때 → 기존 `BUSY_MESSAGE`. `HELP_TEXT`에 두 명령 줄.

- [x] **Step 2: 실패 확인** — Run: `npx vitest run test/persona-condition-create.test.ts test/commands.test.ts` / Expected: FAIL

- [x] **Step 3: 구현**
  - 질문은 `create.ts`(인격 만들기)의 `askOne` 모양을 따른다. 저장 질문: header `"컨디션 시트"`, question `"이 시트를 저장할까요?"`, 선택지 `저장`·`다시 만들기`·`취소`. 고른 label이 아닌 답은 다시 만들기 요청이다.
  - Haiku 호출 옵션은 Global Constraints. 비용은 성공·실패 모두 `onCost`.
  - `HELP_TEXT` 줄: `"  /condition       오늘 인격 컨디션 (인격을 켰을 때)"`, `"  /condition-create [이름]  인격 컨디션 시트 만들기"`.
  - `main.ts`: `showCondition: () => persona.conditionReport()`, `currentPersonaName: persona.snapshot().profile.name`(인격이 있을 때만), `createConditionSheet`는 `onSaved`에서 이름이 지금 인격이면 `persona.setConditionSheet(sheet)`. (2026-12-14 이후: `await`로 기다림, `showCondition`도 Promise)

- [x] **Step 4: 통과 확인** — 같은 명령 PASS, `npm test`·`npm run typecheck` 통과

- [x] **Step 5: Commit** — `git commit -m "feat(persona): /condition과 /condition-create"`

---

### Task 11: 문서와 실제 확인

**Files:**
- Modify: `CLAUDE.md`(구조 표·명령), `README.md`(명령·설정이 적혀 있으면), `docs/suberpowers/specs/2026-12-14-persona-condition-design.md`(구현 중 바뀐 점), `docs/suberpowers/plans/2026-11-05-persona.md`(포화 후속 작업 체크), 이 plan 체크박스

- [x] **Step 1: 문서 갱신** — `CLAUDE.md` 구조 표에 `src/persona/condition/*` 행들, `mood.ts`(기준점·배율·반복 체감)·`runtime.ts`·`prompt.ts`·`commands.ts`·`userConfig.ts` 설명 갱신. 포화 후속 작업을 `- [x]`로.
- [ ] **Step 2: 실제 확인** — `npm run dev -- --persona yuri`에서 `/condition`(시트 없음 문구) → `/condition-create`로 시트 저장(실제 Haiku 한 번) → `/condition` 출력 확인 → 프롬프트 한 번 보내 대화가 정상인지 확인. 결과를 사용자에게 보고한다.
- [x] **Step 3: 최종 확인** — `npm test`, `npm run typecheck`, `npm run build` 모두 통과
- [x] **Step 4: Commit** — `git commit -m "docs(persona): 컨디션 구현 반영"`
