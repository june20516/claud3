# 인격 컨디션 설계

인격 성장 기능의 두 번째 서브 프로젝트다. 전체 순서는 1 경험 기록(완료, `2026-11-19-persona-memory-design.md`) → 4 컨디션(이 문서) → 2 관계 수치 → 3 성격 변경 제안·승인이다. 같은 반복 이벤트 때문에 기분이 포화되는 문제(`plans/2026-11-05-persona.md` 후속 작업)도 이 문서에서 함께 다룬다. 기존 인격 설계는 `2026-11-05-persona-design.md`를 따른다.

## 1. 목적

지금 기분은 이벤트가 없으면 언제나 0(평온)으로 감쇠하므로, 날이 바뀌어도 인격의 바탕 상태가 같다. 컨디션은 며칠~몇 시간 단위로 기분이 돌아갈 기준점과 이벤트에 대한 민감도를 기울이는 바탕 상태다. 얕고 넓은 것(하루 리듬·요일·계절·연휴·인격별 주기)과 드물고 강한 것(감기처럼 며칠 가는 사건)으로 이루어지고, 드문 사건은 사용자가 무리하게 부린 정도에 따라 잘 일어난다.

### 성공 기준

- 같은 일을 해도 날·시간대에 따라 인격의 반응이 조금씩 다르고, 사용자가 이유를 물으면 인격이 드문 사건·연휴를 근거로 답할 수 있다.
- 사용자 화면에는 컨디션이 드러나지 않는다. 확인은 `/condition` 명령으로만 한다.
- 컨디션 시트가 없는 인격, `--persona` 없는 실행은 반복 체감 감소를 빼면 지금과 동작이 같다.
- 테스트 반복 같은 긴 자동 작업에서 같은 이벤트가 몰려도 극단으로 포화되지 않는다(2026-11-19 사례: `testPassed` 약 1시간 29회 → 들뜸 극단).

### 결정 사항 요약

| 항목 | 결정 | 이유 |
|---|---|---|
| 드러나는 정도 | 화면 표시 없음. 인격은 상태 블록에서 사실만 받아 말투로 드러내고, 물으면 답한다 | 원인이 보이면 숨은 맛이 줄어든다 |
| 프롬프트 주입 | 연기 지시 없음. 평범한 날은 아무것도 없고, 드문 사건·연휴가 있는 날만 상태 블록 첫 줄 끝에 단어 몇 개를 붙인다 | 지시가 매 턴 들어가면 같은 연기를 반복해 부자연스럽다. 이름표 없이 위치로 구분한다 |
| 결정 방식 | 시트 규칙 + 하루 한 번 확률 굴림 + 최근 무리 가중 | "선배가 부려먹어서 아프다" 같은 인과를 만든다 |
| 영향 범위 | 감쇠 기준점, 증가분 배율 | 말투는 수치에서 자연스럽게 나온다. 감쇠 속도는 배율과 겹쳐 뺐다 |
| 시트 생성 | `/condition-create`로 Haiku 초안 → 사용자 확인 후 저장. 시트 없으면 컨디션 꺼짐 | 사용자 확인 후 확정(성장 기능 원칙) |
| 저장 | 인격 파일과 따로 시트 파일·상태 파일 | persona-lab과의 인격 파일 계약(`--validate-persona`)을 바꾸지 않는다 |
| 연휴 날짜 | 코드 내장 표(2026~2030) + `config.json`의 개인 휴가 | 음력·대체공휴일은 계산이 까다롭고 외부 API는 키·네트워크가 필요하다 |
| 포화 대응 | 같은 종류 이벤트의 반복 체감 감소(칭찬 포함) | 익숙해지면 덜 반응하는 것이 사람답다 |
| 구조 | 순수 계산 모듈을 기분 계산에 매개변수로 넘김(접근 A) | 기분 이유 목록이 깨끗하고 테스트하기 쉽다. 이벤트로 밀어 넣는 방식(B)은 감쇠와 싸워 톱니가 생기고, 기분 파일에 합치는 방식(C)은 버전을 올려야 한다 |

## 2. 구조

| 파일 | 책임 | I/O |
|---|---|---|
| `src/persona/condition/sheet.ts` | `ConditionSheet`·`ConditionEffect` 타입, 시트 검증(`unknown`에서 좁힘), JSON schema | 없음 |
| `src/persona/condition/state.ts` | `ConditionState` 타입·검증, 하루 굴림(`rollDay`), 하루 요약 갱신, 무리 점수 | 없음 |
| `src/persona/condition/compute.ts` | 시트·상태·연휴·시각 → `Condition` 계산, 문구(`notable`) | 없음 |
| `src/persona/condition/holidays.ts` | 내장 공휴일 표, 연휴 묶음(eve·day·after) 판정 | 없음 |
| `src/persona/condition/store.ts` | 시트·상태 파일 읽기/쓰기, 깨진 상태 파일 `.broken` | 파일 |
| `src/persona/condition/create.ts` | `/condition-create` 흐름: Haiku 초안 → 요약 → 확인 → 저장 | SDK·파일 |
| `src/persona/condition/report.ts` | `/condition` 출력 문구 | 없음 |
| `src/persona/mood.ts` | `decay`에 기준점, `applyEvent`에 배율·반복 수. 요일 배율 코드 삭제 | 없음 |
| `src/persona/runtime.ts` | 하루 굴림·컨디션 계산·하루 요약·상태 저장 연결, 반복 이벤트 시각 목록 | 주입 |
| `src/persona/prompt.ts` | 상태 블록 첫 줄에 `notable` | 없음 |
| `src/persona/bootstrap.ts` | 시트·상태·연휴 설정 읽기 | 파일 |
| `src/persona/store.ts` | 인격 목록에서 `.condition-sheet.json`·`.condition-state.json` 제외 | 파일 |
| `src/commands.ts` | `/condition`, `/condition-create [이름]` | — |
| `src/userConfig.ts` | `holidays: string[]` 읽기·검증 | 파일 |

## 3. 데이터

### 3.1 효과

모든 시트 항목은 같은 효과 모양을 쓴다.

```ts
interface ConditionEffect {
  baseline?: { stress: number; dopamine: number }; // 감쇠 기준점에 더함. 축마다 −40~40
  stressGain?: number;   // stress 증가분 배율. 0.5~2
  dopamineGain?: number; // dopamine 증가분 배율. 0.5~2
}
```

### 3.2 시트 (`<configDir>/personas/<이름>.condition-sheet.json`)

사용자가 확인해 확정한 파일이다. 실행 중에는 읽기만 한다.

```ts
interface ConditionSheet {
  version: 1;
  persona: string;            // 파일 이름의 <이름>과 같아야 한다
  createdAt: string;          // ISO. 주기의 기준일
  daily: Array<{ start: string; end: string; effect: ConditionEffect }>;   // "HH:MM", end < start면 자정을 넘긴다. 최대 6개
  weekdays: Partial<Record<"0" | "1" | "2" | "3" | "4" | "5" | "6", ConditionEffect>>; // Date#getDay 기준
  seasons: Array<{ months: number[]; effect: ConditionEffect }>;          // 1~12. 최대 4개
  holidays: { eve?: ConditionEffect; day?: ConditionEffect; after?: ConditionEffect };
  cycles: Array<{ periodDays: number; amplitude: { stress: number; dopamine: number } }>; // 2~365일, 진폭 축마다 0~20. 최대 2개
  rareEvents: Array<{
    id: string;               // 영문 소문자·숫자·-
    label: string;            // 최대 20자. 상태 블록·/condition에 쓴다
    dailyChance: number;      // 0~0.2
    overworkFactor: number;   // 0~5
    durationDays: [number, number]; // 1~7, min ≤ max
    effect: ConditionEffect;
  }>;                         // 최대 5개
}
```

범위를 벗어나거나 형식이 틀리면 시트 전체를 쓰지 않는다(부분 적용하지 않음).

### 3.3 상태 (`<configDir>/personas/<이름>.condition-state.json`)

```ts
interface ConditionState {
  version: 1;
  rolledOn: string | null;      // 마지막 하루 굴림 날짜(로컬 YYYY-MM-DD)
  activeEvent: { id: string; startOn: string; endOn: string } | null; // endOn 포함
  lastEventEndOn: string | null;
  days: Array<{ date: string; afterHoursTurns: number; maxStress: number }>; // 최근 7일
}
```

파일이 없으면 빈 상태(`rolledOn: null`, `activeEvent: null`, `days: []`)로 시작한다.

### 3.4 계산 결과

```ts
interface Condition {
  baseline: { stress: number; dopamine: number };
  stressGain: number;
  dopamineGain: number;
  notable: string[];            // 드문 사건·연휴 문구. 평범한 날은 []
  sources: string[];            // /condition 표시용("월요일", "겨울", "아침 시간대", "주기 28일 상승 구간" 등)
}
```

### 3.5 수치 (`tuning.ts`)

| 상수 | 값 | 뜻 |
|---|---|---|
| `CONDITION_BASELINE_LIMIT` | 40 | 합친 기준점의 축별 절댓값 상한. 극단(85) 근처에 머물지 않게 한다 |
| `CONDITION_GAIN_RANGE` | `[0.5, 2]` | 합친 배율 범위 |
| `OVERWORK_WINDOW_DAYS` | 7 | 무리 점수를 보는 날 수(오늘 제외) |
| `OVERWORK_AFTER_HOURS_TURNS` | 10 | 하루에 업무 시간 밖 사용자 턴이 이 이상이면 무리한 날 |
| `OVERWORK_STRESS` | 60 | 하루 stress 최댓값이 이 이상이면 무리한 날 |
| `RARE_EVENT_COOLDOWN_DAYS` | 7 | 드문 사건이 끝난 뒤 새로 굴리지 않는 날 수 |
| `REPEAT_WINDOW_MS` | 30분 | 반복으로 세는 시간 창 |
| `REPEAT_DAMPING` | 0.5 | 반복 체감 계수 |
| `SHEET_BUDGET_USD` | 0.10 | 시트 초안 one-shot 예산 |
| `SHEET_TIMEOUT_MS` | 60초 | 시트 초안 시간 제한 |

`WEEKDAY_STRESS_MULTIPLIERS`(월 1.2, 금 0.8)는 남기되 시트가 없을 때의 기본 `stressGain`으로만 쓴다.

## 4. 흐름

### 4.1 컨디션 계산 (`computeCondition(sheet, state, holidays, now)`)

- 시트가 없으면 `baseline 0`, `stressGain = WEEKDAY_STRESS_MULTIPLIERS[요일] ?? 1`, `dopamineGain 1`, `notable []`이다. 지금 동작과 같다.
- 시트가 있으면 지금 해당하는 효과를 모은다.
  - `daily`: 현재 시각이 구간 안이면(start 이상 end 미만, 자정 넘김 처리).
  - `weekdays`: 오늘 요일.
  - `seasons`: 이번 달이 `months`에 있으면.
  - `holidays`: 4.4의 eve·day·after.
  - `cycles`: 기준점에 `amplitude × sin(2π × d / periodDays)`를 더한다. `d`는 `createdAt` 로컬 날짜부터 오늘까지의 날 수다. 출처 문구는 주기마다 하나씩이며 `cos(2π·d/periodDays) >= 0`이면 "주기 <periodDays>일 상승 구간"(예: "주기 28일 상승 구간"), 아니면 "주기 <periodDays>일 하강 구간"이다.
  - `rareEvents`: `activeEvent`가 오늘을 포함하고 그 `id`가 시트에 있으면.
- `sources`(`/condition`의 반영 줄)에는 드문 사건·연휴를 넣지 않는다. 둘은 `notable`로 따로 보인다.
- 기준점은 더한 뒤 축마다 ±40으로 자르고, 배율은 곱한 뒤 0.5~2로 자른다. 검증을 통과한 시트에서는 생기지 않지만, 효과나 주기 한 항목이 NaN 같은 유한하지 않은 값이면 그 항목만 건너뛰고(더하기는 0, 곱하기는 1로 취급) 나머지는 그대로 쓴다. 두 축 모두 반영하지 못한 주기(예: `periodDays: 0`)는 `sources`에도 넣지 않는다.
- `notable` 문구:
  - 드문 사건: `<label> <n>일째`(시작일이 1일째).
  - 연휴: eve `내일부터 <이름> 연휴`, day `<이름> 연휴`, after `<이름> 연휴 끝`.

### 4.2 하루 굴림 (`rollDay(sheet, state, today, random)`)

기분을 갱신하는 모든 진입점(`onPrompt`·`onEvents`)과 `/condition`(`conditionReport`, 4.8 참고)에서 `rolledOn`이 `null`이거나 오늘보다 앞이면 한 번 실행하고 상태를 저장 대상으로 표시한다.

1. `activeEvent.endOn < today`이면 지우고 `lastEventEndOn`에 기록한다. 시트에 없는 `id`도 지우되, 이때는 `lastEventEndOn`을 갱신하지 않는다.
2. `activeEvent`가 없고 `lastEventEndOn`부터 `RARE_EVENT_COOLDOWN_DAYS`가 지났으면 `rareEvents`를 시트 순서대로 굴린다.
   - 확률 = `min(1, dailyChance × (1 + overworkFactor × 무리 점수))`
   - 무리 점수 = 최근 `OVERWORK_WINDOW_DAYS`일(오늘 제외) 중 무리한 날 수 ÷ 7
   - 처음 걸린 사건 하나만 시작한다. 기간은 `durationDays` 범위에서 균등하게 고르고, `startOn = today`, `endOn = today + 기간 − 1`이다.
3. 밀린 날은 소급하지 않는다. 오늘 하루만 굴린다.
4. `rolledOn = today`.
5. `random`은 주입한다(`() => number`, 0 이상 1 미만).

### 4.3 하루 요약

- `onPrompt`의 사용자 입력마다: 오늘 요약이 없으면 만든다. 프로필의 업무 시간 밖이면 `afterHoursTurns += 1`. `workHours`가 `null`이면 세지 않는다.
- 기분이 바뀔 때마다 `maxStress = max(maxStress, stress)`.
- 오늘 기준 0~`OVERWORK_WINDOW_DAYS + 1`일 밖의 요약(오늘보다 뒤 날짜 포함)은 버린다.
- 상태 저장은 기분 저장(`commit`)과 같은 직렬화 흐름에서 바뀌었을 때만 한다.

### 4.4 연휴 판정

- 공휴일 집합 = 내장 표(`holidays.ts`) ∪ `config.json`의 `holidays`(이름 "휴가").
- 연휴 묶음 = 공휴일 또는 토·일인 날이 이어진 최대 구간 중 공휴일이 하나 이상 있는 구간.
- day: 오늘이 묶음 안. eve: 묶음 시작 전날. after: 묶음 끝 다음 날.
- 묶음 이름은 묶음 안 공휴일 중 설날·추석이 있으면 그 이름, 없으면 첫 공휴일 이름이다. 표에는 대체공휴일도 원래 이름(예: "설날")으로 넣는다.
- 내장 표는 2026~2030년 전체 목록이다(부록). 2031년부터는 양력 고정일(1/1, 3/1, 5/1, 5/5, 6/6, 7/17, 8/15, 10/3, 10/9, 12/25)만 쓴다. 선거일과 임시공휴일은 넣지 않는다. 필요하면 `config.json`에 더한다.

### 4.5 기분 반영 (`mood.ts`)

- `decay(state, now, baseline = {0, 0})`: 축마다 `값 = baseline + (값 − baseline) × 0.5^(경과 / 반감기)`. 감쇠하는 시점의 기준점을 쓴다.
- `applyEvent(state, event, profile, now, modifiers?)`. `modifiers = { stressGain, dopamineGain, repeatCount }`, 없으면 `{1, 1, 0}`.
- 계산 순서: 기본 변화량(연속 실패 가산) → 민감도 → 컨디션 배율(**증가분에만**) → 반복 체감 → 커플링 → 범위·업무 시간 상한.
- 요일 배율 코드는 `mood.ts`에서 지운다. 시트가 없을 때는 4.1의 기본 `stressGain`이 같은 일을 한다.

### 4.6 반복 체감 감소

- 대상: `toolSuccess`, `testPassed`, `praise`, `slowTurn`, `memoryPressure`, `cpuBusy`.
- 제외: `toolFailure`·`repeatedPrompt`·`insult`(반복될수록 짜증 나는 것이 의도), `userAction`·`recall`(상한·쿨다운이 따로 있음), `afterHours`·`weekendStart`·`returnAfterBreak`(세션 신호).
- 배율 = `1 / (1 + REPEAT_DAMPING × n)`. `n`은 최근 `REPEAT_WINDOW_MS` 안에 이미 적용된 같은 종류 이벤트 수다.
- 런타임이 종류별 최근 적용 시각을 메모리에만 둔다. 기분 파일 형식은 바뀌지 않고, 재시작하면 비운다.
- 시트가 없는 인격에도 적용한다.

### 4.7 프롬프트

- `buildTurnContext`의 첫 줄(`headline`) 끝에 `notable`이 있으면 ` · `로 이어 붙인다. 이름표는 쓰지 않는다.
  ```
  [유리 상태] 방향: 차가운 붕괴(보통) · 감기 2일째. stress 22, dopamine −34.
  ```
- 평범한 날(`notable []`)에는 상태 블록이 지금과 같다.
- 시스템 append는 바꾸지 않는다. 특별한 날에는 매 턴 상태 블록에 들어가므로 시작 주입이 필요 없고, 세션이 날을 넘기면 시작 주입은 틀린 정보가 된다.

### 4.8 `/condition`

인격이 열려 있을 때만 동작한다. 화면 출력(사용자가 직접 보는 곳)이라 숫자와 이유를 모두 보인다.

```
오늘 컨디션
  감기 3일 중 2일째 (12-16까지)
  기준점 stress +18, dopamine −22 · 증가 배율 stress ×1.5, dopamine ×0.8
  반영: 월요일, 겨울, 아침 시간대, 주기 28일 상승 구간
  최근 7일 무리한 날 2일
```

- 사건 줄 형식은 `<label> <총 일수>일 중 <n>일째 (<MM-DD>까지)`이고, 무리한 날 수는 `round(무리 점수 × 7)`이다.
- `/condition`도 hook과 같은 직렬화 안에서 하루 굴림을 거쳐 보고한다. 그날 첫 입력 전이나 시트를 바꾼 직후에도 새 사건이 보이고, 굴림으로 바뀐 상태는 저장한다.
- 턴 처리 중이면 앞선 기분 처리가 끝난 뒤 출력된다(대개 판단기 시간 제한 10초 이내).
- 시트는 있는데 굴림·계산이 실패하면 경고(5절) 후 `컨디션을 계산하지 못했어요: <이유>`를 낸다(시트 없음 문구나 기본값으로 꾸미지 않는다).
- 시트가 없으면 `컨디션 시트가 없어요. /condition-create로 만들 수 있어요.`
- 시작할 때 컨디션 파일을 읽지 못해 컨디션 없이 열었으면 `컨디션 파일을 읽지 못해 이번 실행은 컨디션 없이 시작했어요: <이유>`(디스크에 시트가 있을 수 있어 시트 없음 문구를 쓰지 않는다).
- 인격이 없으면 `인격을 켜고(--persona) 실행했을 때만 쓸 수 있어요.`

### 4.9 `/condition-create [이름]`

이름이 없으면 지금 켜진 인격, 둘 다 없으면 사용법을 출력한다.

1. 인격 파일을 읽는다. 없으면 `인격 "<이름>"을 찾을 수 없어요.`
2. Haiku(`claude-haiku-5-5`) one-shot(`runStructuredQuery`, 도구 없음, JSON schema, `SHEET_BUDGET_USD`, `SHEET_TIMEOUT_MS`)으로 초안을 만든다.
   - 입력: 인격의 이름·소개·성격·기분별 성향·민감도·업무 시간, 시트 형식과 범위, 작성 지침.
   - 지침: 성격에 맞는 하루 리듬과 계절 선호, 인격다운 드문 사건 1~3개, 효과는 범위 안에서 작게. 연휴 날짜는 만들지 말고 효과만 쓴다.
3. 검증한다. 실패하면 한 번 더 요청하고, 그래도 실패하면 `시트 초안을 만들지 못했어요: <이유>`로 끝낸다.
   - 호출이 `SHEET_TIMEOUT_MS`를 넘겨 끊기면 이유는 `시간 초과(60초)`다(사용자 Esc 취소는 취소 문구).
4. 사람이 읽을 요약을 출력한다(시간대·요일·계절·연휴 경향 한 줄씩, 드문 사건별 이름·확률·기간·영향).
5. `askQuestions`로 묻는다: 저장 / 다시 만들기(요청 한 줄을 입력하면 지침에 붙여 2번부터) / 취소.
6. 시트가 이미 있으면 덮어쓸지 한 번 더 묻는다. 저장하면 상태 파일을 지운다.
7. 지금 켜진 인격의 시트면 런타임에 바로 반영하고 끝날 때까지 기다린다(`await runtime.setConditionSheet`). 런타임은 진행 중인 hook 뒤에(직렬화) 시트를 바꾸고 초기 상태를 저장하므로, 상태 파일을 지운 뒤 앞선 hook이 옛 상태를 다시 써도 덮인다. 반영이 실패하면 `런타임 반영 실패: <이유>`를 출력하고 저장 안내는 이어 간다.
- 생성 중 Esc 취소는 `/persona-create`와 같은 `commandSignal`을 쓴다.

## 5. 에러 처리

| 상황 | 동작 |
|---|---|
| 시트 파일 없음 | 컨디션 없이 연다(경고 없음) |
| 시트 JSON·검증 실패, `persona` 불일치 | 경고 한 번(`컨디션 시트를 읽지 못해 컨디션 없이 시작해요: <이유>`), 컨디션 없이 연다. 파일은 건드리지 않는다 |
| 상태 파일 깨짐 | `.broken`으로 옮기고 빈 상태로 시작(기분 파일과 같음). 검증 기준: 날짜는 `YYYY-MM-DD`, 카운트는 0 이상 정수, 사건은 `startOn ≤ endOn`이고 `id`가 비어 있지 않음 |
| `config.json`의 `holidays` 형식 오류 | 해당 값만 무시하고 경고(기존 설정 경고 방식) |
| 시트·상태 파일 읽기 자체 실패(권한 등) | 경고 한 번(`컨디션 파일을 읽지 못해 이번 실행은 컨디션 없이 시작합니다: <메시지>`), 컨디션 없이 열고 상태를 저장하지 않는다. `/condition`은 `컨디션 파일을 읽지 못해 이번 실행은 컨디션 없이 시작했어요: <이유>`를 낸다. 실행 중 `/condition-create`로 새 시트를 저장하면(옛 상태 파일을 지운 뒤 `setConditionSheet`) 저장을 켜고 `/condition`도 평소 보고로 돌아간다 |
| 굴림·계산 예외 | 경고(`인격 컨디션 계산 오류: <메시지>`, 런타임당 한 번). 기분 턴은 계속되고 그 턴은 컨디션 없이(기본값) 계산한다. `/condition`이면 기본값 대신 `컨디션을 계산하지 못했어요: <이유>`를 낸다 |
| 상태 저장 실패 | 경고(`인격 컨디션 상태 저장 오류: <메시지>`, 런타임당 한 번). 기분 턴은 계속되고 다음 commit에서 다시 저장한다 |
| 시계가 거꾸로 감 | 오늘이 `rolledOn`보다 앞이면 굴리지 않는다. 활성 사건은 날짜 비교로만 판정한다. 오늘보다 뒤 날짜 요약은 버린다 |

## 6. 테스트

자동 테스트는 실제 API를 부르지 않는다. 가짜 시계, 고정 난수, 가짜 `queryFn`, 임시 설정 디렉터리를 쓴다.

- `sheet.ts`: 정상 시트, 범위 밖·형식 오류·개수 초과 거부.
- `compute.ts`: 시트 없음 = 요일 기본 배율, 효과 합치기·잘라내기, 자정 넘는 `daily`, 주기 사인 값, 활성 사건 문구(n일째), 시트에 없는 사건 무시.
- `holidays.ts`: 내장 표 조회, 주말과 이어진 묶음, eve·day·after, 묶음 이름(설날·추석 우선), 개인 휴가, 2031년 고정일.
- `state.ts`: 하루 한 번만 굴림, 시계가 거꾸로 가면 굴리지 않음, 확률·무리 가중, 쿨다운, 한 번에 하나, 소급 안 함, 기간 끝 정리, 요약 갱신·오래된 요약 버림.
- `mood.ts`: 기준점을 향한 감쇠, 배율은 증가분에만, 반복 체감 계산 순서, 기존 테스트 유지(시트 없음 경로).
- `runtime.ts`: 날 바뀜 굴림·저장, 반복 체감 대상·비대상·30분 창, 하루 요약, 컨디션 예외 격리, `setConditionSheet`(진행 중인 hook 뒤 직렬화된 교체·초기 상태 저장 순서), `conditionReport`(굴림·바뀐 상태 저장, 계산 실패 문구).
- `prompt.ts`: `notable` 있음·없음 첫 줄.
- `report.ts`·`commands.ts`: `/condition` 출력 세 경우, `/condition-create` 저장·다시 만들기·취소·덮어쓰기·검증 실패 재시도.
- `store.ts`: 인격 목록에서 컨디션 파일 제외, 상태 파일 `.broken`.
- `userConfig.ts`: `holidays` 읽기·잘못된 값 경고.

## 7. 범위 밖

- `/persona-create` 끝에서 컨디션 시트도 만들지 묻기.
- 시트 항목을 명령으로 고치기(지금은 파일을 직접 고치거나 다시 만든다).
- 캐릭터 패널·상태 줄 표시.
- 외부 공휴일 API, 2031년 이후 음력 명절 계산.
- ~~`cpuBusy` 판정 기준 재검토~~ → 별도 작업으로 완료(darwin은 실제 CPU 사용률, `2026-11-05-persona-design.md` 이벤트 표).

## 부록: 내장 공휴일 표 (2026~2030)

출처: kholidayz.com 연도별 목록(인사혁신처 고시·「관공서의 공휴일에 관한 규정」 기준)을 2027년 월력요항 보도(세계일보 2026-06-29, 설날 2/7·대체공휴일 2/9)와 Wikipedia 음력 명절 표로 대조했다. 2028년 이후는 월력요항 발표 전이라 규정으로 계산한 잠정 날짜이며, 바뀌면 표를 고친다. 선거일은 넣지 않았다. `*`는 대체공휴일이다.

| 연도 | 날짜 |
|---|---|
| 2026 | 1/1 신정, 2/16~18 설날, 3/1 삼일절, 3/2* 삼일절, 5/1 노동절, 5/5 어린이날, 5/24 부처님오신날, 5/25* 부처님오신날, 6/6 현충일, 7/17 제헌절, 8/15 광복절, 8/17* 광복절, 9/24~26 추석, 10/3 개천절, 10/5* 개천절, 10/9 한글날, 12/25 크리스마스 |
| 2027 | 1/1 신정, 2/6~8 설날, 2/9* 설날, 3/1 삼일절, 5/1 노동절, 5/3* 노동절, 5/5 어린이날, 5/13 부처님오신날, 6/6 현충일, 7/17 제헌절, 7/19* 제헌절, 8/15 광복절, 8/16* 광복절, 9/14~16 추석, 10/3 개천절, 10/4* 개천절, 10/9 한글날, 10/11* 한글날, 12/25 크리스마스, 12/27* 크리스마스 |
| 2028 | 1/1 신정, 1/26~28 설날, 3/1 삼일절, 5/1 노동절, 5/2 부처님오신날, 5/5 어린이날, 6/6 현충일, 7/17 제헌절, 8/15 광복절, 10/2~4 추석(10/3 개천절 겹침), 10/5* 개천절·추석, 10/9 한글날, 12/25 크리스마스 |
| 2029 | 1/1 신정, 2/12~14 설날, 3/1 삼일절, 5/1 노동절, 5/5 어린이날, 5/7* 어린이날, 5/20 부처님오신날, 5/21* 부처님오신날, 6/6 현충일, 7/17 제헌절, 8/15 광복절, 9/21~23 추석, 9/24* 추석, 10/3 개천절, 10/9 한글날, 12/25 크리스마스 |
| 2030 | 1/1 신정, 2/2~4 설날, 2/5* 설날, 3/1 삼일절, 5/1 노동절, 5/5 어린이날, 5/6* 어린이날, 5/9 부처님오신날, 6/6 현충일, 7/17 제헌절, 8/15 광복절, 9/11~13 추석, 10/3 개천절, 10/9 한글날, 12/25 크리스마스 |
