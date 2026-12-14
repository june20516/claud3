# 인격 관계 수치 설계

인격 성장 기능의 세 번째 서브 프로젝트다. 순서는 1 경험 기록(완료) → 4 컨디션(완료) → 2 관계 수치(이 문서) → 3 성격 변경 제안·승인이다. 기억(`2026-11-19-persona-memory-design.md`)과 컨디션(`2026-12-14-persona-condition-design.md`) 위에 얹는다.

## 1. 목적

기분은 감쇠하고 컨디션은 날마다 바뀌지만, 사용자와 함께 보낸 시간은 어디에도 쌓이지 않는다. 관계 수치는 감쇠하지 않는 **친밀도·신뢰** 두 축으로, 함께 지낸 시간과 기억에 남은 일을 근거로 천천히 움직인다. 친밀도 단계가 오르면 인격의 태도 서술이 바뀌고, 두 축은 사용자에게서 온 기분 이벤트의 민감도를 기울인다.

### 성공 기준

- 몇 주 함께 지내면 처음과 말투·태도가 확실히 다르고, 왜 달라졌는지 기억과 `/relationship`으로 설명할 수 있다.
- 단계가 바뀔 때마다 태도 서술은 사용자가 승인한 것만 쓰인다.
- 관계는 시간의 흐름 안에서 이어진다. 규칙을 바꿔도 지나간 관계는 다시 쓰지 않는다(사용자가 명시적으로 다시 계산을 고를 때만 예외).
- 수치와 영향 관계는 규칙 파일 하나로 조정할 수 있고, 다시 빌드·승격할 필요가 없다.
- `--persona` 없이 실행하면 지금과 동작이 같다. 관계 파일이 없는 인격은 시작값에서 시작하며, 0단계에서는 시스템 append가 지금과 같다.

### 결정 사항 요약

| 항목 | 결정 | 이유 |
|---|---|---|
| 방향 | 오르내리지만 내리막은 어렵게 | 쌓인 관계가 하루 만에 무너지지 않는다. 긴장감은 남긴다 |
| 움직이는 것 | 기억 기록 때 Haiku가 매긴 경험별 변화 + 함께한 날 규칙 가산 | 근거가 남고, 평범하게 오래 같이 지낸 것도 반영된다 |
| 축 | 친밀도(편한 정도, 단계 결정)와 신뢰(믿는 정도) | "편하지만 못 믿는" 관계를 표현할 수 있다 |
| 영향 | 단계별 태도 서술(시스템 append), 사용자 기인 이벤트의 민감도 배율 | 말투는 서술에서 자연스럽게 나온다 |
| 단계 서술 | 단계에 오를 때 기억을 근거로 Haiku가 쓰고 사용자가 승인 | 실제로 있었던 일이 반영된다. 3번(성격 변경 승인)의 예행 |
| 거절 | 승인 / 다시 쓰기 / 나중에. 나중에면 이전 단계 서술을 계속 씀 | 사용자가 인정하지 않은 관계는 반영되지 않는다 |
| 판단 위치 | 기억 기록 프롬프트에 관계 변화를 얹음(접근 A) | 추가 Haiku 호출이 없고 근거가 경험에 바로 붙는다 |
| 계산 | 원장 + 스냅샷. 평소에는 새 항목만 더함 | 쌓일수록 계산이 커지지 않는다 |
| 규칙 변경 | 기본은 지금부터만(묻지 않음). 처음부터 다시는 `/relationship recompute`로만 | 관계는 그때 규칙으로 쌓인 연속된 시간이다 |
| 규칙 관리 | 기본값 코드 + 전역·인격별 JSON 덮어쓰기 | 함께 쓰며 조정한다 |
| 화면 | 패널·상태 줄 표시 없음. `/relationship`으로 확인 | 기분·컨디션과 같은 원칙 |

## 2. 구조

| 파일 | 책임 | I/O |
|---|---|---|
| `src/persona/relationship/rules.ts` | `RelationshipRules` 타입, 기본값, 검증·부분 병합, 지문, 직선 사상(`linear`) | 없음 |
| `src/persona/relationship/ledger.ts` | 관계 파일 타입·검증, 원장 합치기(경험 id·날짜) | 없음 |
| `src/persona/relationship/compute.ts` | 스냅샷에 새 항목 반영(증분), 처음부터 다시 계산, 단계(하향 여유), 규칙 변경 기록, 민감도 배율 | 없음 |
| `src/persona/relationship/proposal.ts` | 단계 서술 Haiku 프롬프트·schema·출력 해석, 제안 생성 | SDK |
| `src/persona/relationship/report.ts` | `/relationship` 출력 문구, 다시 계산 미리보기 문구 | 없음 |
| `src/persona/relationship/store.ts` | 관계 파일·규칙 파일 읽기/쓰기(잠금 안에서 디스크와 합침), 깨진 파일 `.broken` | 파일 |
| `src/persona/relationship/tracker.ts` | 원장 추가·스냅샷 갱신·저장 재시도·제안 생성·승인·다시 쓰기·다시 계산을 묶는 관계 추적기(부트스트랩에서 떼어 내 테스트. 부트스트랩은 이를 만들어 `onRecorded`와 `PersonaRelationship`에 연결) | 주입 |
| `src/persona/relationship/review.ts` | `/relationship review`(대기 제안 승인·다시 쓰기·나중에), `/relationship recompute` 흐름 | SDK·파일 |
| `src/persona/fileLock.ts` | `memoryStore.ts`의 디렉터리 잠금을 공용으로 옮김 | 파일 |
| `src/persona/memory/experience.ts` | `Experience.relationship?: { intimacy; trust }`(원래 값) | 없음 |
| `src/persona/memory/recordPrompt.ts` | 출력 schema·프롬프트에 `intimacy`·`trust`, 해석(빠지거나 범위 밖이면 0) | 없음 |
| `src/persona/memory/recorder.ts` | 저장 성공 뒤 새 경험을 `onRecorded`로 넘김 | — |
| `src/persona/runtime.ts` | 관계 민감도 배율 적용, 그날 첫 사용자 입력에 함께한 날 기록, 관계 상태 갱신 구독 | 주입 |
| `src/persona/prompt.ts` | 시스템 append의 `## 지금의 관계` 단락 | 없음 |
| `src/persona/bootstrap.ts` | 관계 파일·규칙 읽기, 규칙 변경 기록, 기록기·런타임 연결, 대기 제안 여부 | 파일 |
| `src/persona/store.ts` | 인격 목록에서 `.relationship.json`·`.relationship-rules.json` 제외 | — |
| `src/commands.ts`, `src/main.ts` | `/relationship`, `/relationship review`, `/relationship recompute`, 대기 제안이 있으면 시작 명령 | — |

## 3. 데이터

### 3.1 규칙 (`RelationshipRules`)

```ts
interface RelationshipRules {
  start: { intimacy: number; trust: number };            // 기본 10, 10. 0~100
  stages: number[];                                      // 단계 경계(친밀도). 기본 [20, 45, 75]. 1~100, 엄격히 오름차순, 1~6개
  stageDropMargin: number;                               // 기본 5. 0~20
  experience: {
    scale: number;                                       // 기본 0.5. 0~2. 반영량 = 원래 값 × 중요도 × scale
    negativeFactor: number;                              // 기본 0.5. 0~1. 음수 반영량에 곱함
    fullNegativeImportance: number;                      // 기본 3. 1~4. 이 중요도 이상인 음수는 negativeFactor를 곱하지 않음(4면 항상 곱함)
  };
  dailyTogether: { intimacy: number; trust: number };    // 기본 1, 0. −5~5
  dailyGainCap: number;                                  // 기본 5. 0~100. 축마다 하루 오르는 양의 상한(내려가는 쪽은 없음)
  sensitivity: {
    trustToStressGain: { at0: number; at100: number };       // 기본 1 → 0.7. 0.5~2
    intimacyToDopamineGain: { at0: number; at100: number };  // 기본 1 → 1.3. 0.5~2
    events: string[];                                    // 기본 ["praise", "insult", "repeatedPrompt", "userAction"]. 알려진 기분 이벤트 종류만
  };
}
```

- **직선 사상**: `linear({ at0, at100 }, value) = at0 + (at100 − at0) × value / 100`. 수치 → 영향 관계는 모두 이 모양 하나로 읽는다.
- **덮어쓰기**: 기본값 ← `<configDir>/relationship-rules.json` ← `<configDir>/personas/<이름>.relationship-rules.json` 순으로 부분 병합한다(객체는 깊이 병합, 배열은 통째로 교체). 세션 시작 때 한 번 읽는다.
- **검증**: 항목별로 범위를 보고, 틀린 항목만 경고하고 그 항목은 아래 단계(기본값 또는 전역 파일)의 값을 쓴다. 파일이 JSON이 아니면 그 파일 전체를 무시하고 경고한다.
- **지문**: 병합한 규칙을 키 정렬한 JSON 문자열. 스냅샷의 규칙과 비교한다.

### 3.2 관계 파일 (`<configDir>/personas/<이름>.relationship.json`)

```ts
interface RelationshipFile {
  version: 1;
  entries: RelationshipEntry[];       // 원장. 넣은 순서 유지, 지우지 않음
  togetherDays: string[];             // 원장. 함께한 날(로컬 YYYY-MM-DD), 넣은 순서 유지, 중복 없음
  snapshot: RelationshipSnapshot;
  stages: {
    approved: ApprovedStage[];        // 단계별 확정 서술. 같은 단계는 최신 하나
    pending: StageProposal | null;
    proposalFailures: number;
  };
  history: RelationshipEvent[];       // 최근 RELATIONSHIP_HISTORY_MAX개
}

interface RelationshipEntry { id: string; at: string; importance: 1 | 2 | 3; intimacy: number; trust: number } // id = 경험 id, 값은 −3~3 정수
interface RelationshipSnapshot {
  intimacy: number; trust: number;    // 0~100
  stage: number;                      // 0 = 시작 단계
  appliedEntries: number;             // entries 앞에서부터 반영한 개수
  appliedDays: number;                // togetherDays 앞에서부터 반영한 개수
  gainsByDay: Array<{ date: string; intimacy: number; trust: number }>; // 하루 상한용, 최근 RELATIONSHIP_GAIN_DAYS일만 보관
  rules: RelationshipRules;           // 이 스냅샷을 이어 갈 때 쓰는 규칙
}
interface ApprovedStage { stage: number; text: string; approvedAt: string; evidence: string[] }
interface StageProposal { stage: number; text: string; evidence: string[]; createdAt: string; request: string | null }
interface RelationshipEvent { at: string; kind: "rulesChanged" | "recomputed"; detail: string }
```

- 원장 합치기는 잠금 안에서 디스크를 다시 읽고, 디스크에 없는 경험 id·날짜만 **뒤에 붙인다**. 그래서 여러 창에서 써도 넣은 순서가 하나로 정해지고, `appliedEntries`·`appliedDays` 위치 표시가 유효하다.
- 두 축이 모두 0인 경험은 원장에 넣지 않는다.
- 실행 중에 디스크의 관계 파일이 깨진 것을 발견하면 `.broken`으로 옮기지 않고 저장 실패로 처리한다(조용히 데이터를 잃지 않게). `.broken` 처리는 시작 때 읽기에서만 한다.
- 파일이 없으면 `entries []`, `togetherDays []`, 스냅샷은 `start` 값·0단계·반영 0개·현재 규칙으로 시작한다.

### 3.3 수치 (`tuning.ts`)

| 상수 | 값 | 뜻 |
|---|---|---|
| `RELATIONSHIP_HISTORY_MAX` | 20 | 관계 이력 보관 개수 |
| `RELATIONSHIP_GAIN_DAYS` | 8 | `gainsByDay` 보관 일수 |
| `STAGE_PROPOSAL_MAX_FAILURES` | 3 | 단계 서술 생성 연속 실패 후 다음 단계 전까지 포기 |
| `STAGE_PROPOSAL_MEMORIES` | 15 | 서술 생성에 넣는 기억 수(중요도·최근 순) |
| `STAGE_TEXT_MAX` | 200 | 단계 서술 최대 글자 수 |
| `STAGE_EVIDENCE_MAX` | 3 | 근거 기억 수 |
| `PROPOSAL_BUDGET_USD` | 0.05 | 서술 생성 one-shot 예산 |
| `PROPOSAL_TIMEOUT_MS` | 60초 | 서술 생성 시간 제한 |

관계 규칙의 기본값은 `tuning.ts`가 아니라 `rules.ts`의 `DEFAULT_RELATIONSHIP_RULES`에 둔다(규칙 파일과 같은 모양을 한 곳에서 본다).

## 4. 흐름

### 4.1 기록 (경험별 관계 변화)

1. 기억 기록 Haiku의 출력 항목에 `intimacy`·`trust`(−3~3 정수)를 더한다. 프롬프트에 두 축의 뜻과 예시를 넣는다.
   - 친밀도: 함께 한 일로 편해지거나 멀어진 정도. 예: 밤새 같이 버그를 잡음 +, 농담을 주고받음 +, 차갑게 대함 −.
   - 신뢰: 믿고 맡기거나 믿음이 깨진 정도. 예: 맡긴 일을 끝까지 해냄 +, 실수를 감싸 줌 +, 무시하거나 함부로 대함 −.
   - 대부분의 일은 0이다. 큰 값은 드물게.
2. 해석: 값이 없거나 정수가 아니거나 범위 밖이면 그 축은 0. 기억 항목 자체는 그대로 남긴다.
3. 기록기는 기억 저장이 성공하면 새 경험(`relationship` 포함)을 `onRecorded`로 넘긴다. 부트스트랩이 이를 받아 원장에 넣고(4.3), 스냅샷을 갱신하고, 런타임에 알린다.

주의: 관계 파일을 읽을 때 저장된 스냅샷의 `rules`도 지금 규칙 검증을 통과해야 한다. 그래서 앞으로 규칙 항목의 허용 범위를 좁히면 기존 파일이 검증에 걸려 `.broken`으로 옮겨질 수 있다(5절). 범위를 좁힐 때는 저장된 `rules`를 새 범위로 옮기는 마이그레이션을 함께 둔다.

### 4.2 함께한 날

런타임은 사용자 입력(기계 입력 제외)이 들어온 날이 원장에 아직 없으면 그 날을 넣는다(실행당 날짜별 한 번). 저장은 관계 저장 흐름(4.3)을 쓰고 기분 대기열을 막지 않는다.

### 4.3 스냅샷 갱신 (증분)

원장에 새 항목이 생기면(기록, 함께한 날) 잠금 안에서 디스크와 합친 뒤 `appliedEntries`·`appliedDays` 뒤의 항목만 스냅샷의 `rules`로 반영한다. 두 원장의 새 항목은 날짜 오름차순으로 섞어 반영한다. 같은 날이면 함께한 날을 먼저, 같은 종류끼리는 원장에 넣은 순서대로 반영한다.

- 경험 항목의 날짜는 대화 시각이 아니라 기록 시각(`Experience.at`)이다. 자정 근처 대화는 다음 날 상한으로 셀 수 있다.
- 스냅샷은 도착한 순서대로 이어 가는 관계의 역사다. 단계 하향 여유 때문에 결과가 순서에 따라 달라질 수 있어, "증분 = 처음부터 다시 계산"은 항목이 날짜 순으로 들어온 경우에만 보장한다(다른 창이 옛 날짜 항목을 늦게 붙이면 다를 수 있다).

- 경험 항목, 축마다: `d = 원래 값 × 중요도 × scale`. `d < 0`이고 `중요도 < fullNegativeImportance`면 `d × negativeFactor`.
- 함께한 날 항목: `dailyTogether`를 더한다.
- 하루 상한: 함께한 날 가산을 포함해 양수 반영은 항목 날짜(로컬)의 `gainsByDay` 합이 `dailyGainCap`을 넘지 않게 자른다. 음수는 자르지 않는다.
- 결과는 0~100으로 자른다. 내부 값은 소수를 그대로 두고, 화면에는 내림해서 보인다(4.9). 그리고 단계를 다시 정한다: 친밀도가 다음 경계 이상이면 오르고(여러 단계 가능), 현재 단계 경계 − `stageDropMargin` 미만이면 내려간다.
- `gainsByDay`는 `RELATIONSHIP_GAIN_DAYS`일만 남긴다.

### 4.4 규칙 변경 (기본: 지금부터만)

세션 시작 때 병합한 규칙의 지문이 스냅샷 `rules`와 다르면 묻지 않고 스냅샷 `rules`를 새 규칙으로 바꾼다. 두 창을 띄운 사이에 규칙 파일을 고쳐 두 창이 서로 다른 규칙으로 시작하면 `rulesChanged`가 번갈아 기록될 수 있다(규칙 변경은 시작 때 한 번만 시도해 줄인다). 수치(친밀도·신뢰)는 그대로다. 규칙이 바뀌면 지금 단계에서 시작해 새 규칙(하향 여유 포함)으로 단계를 다시 정한다(4.3과 같은 계산). 그래서 단계와 무관한 규칙만 바뀌면 여유 구간 안의 단계는 그대로이고(경계 45, 여유 5, 친밀도 42면 2단계 유지), 단계 수가 줄거나 경계를 옮기면(`[12, 45, 75]` → `[30, 60, 90]`, 친밀도 40이면 60 − 5 미만이라 1단계) 그 자리에서 맞춰지며, 그 뒤의 대기 판정·주입·제안은 모두 다시 정한 스냅샷 단계를 쓴다. 단계가 오르면 `proposalFailures`를 0으로 되돌린다. 이력에 `rulesChanged`와 바뀐 항목(`experience.negativeFactor 0.5 → 0.7`)을 남기고, 단계가 바뀌었으면 `단계 3 → 2`를 덧붙인다.

### 4.5 처음부터 다시 계산 (`/relationship recompute`)

1. 원장 전체를 넣은 순서대로 현재 규칙으로 계산한다(시작값·0단계에서).
2. 미리보기를 보여 준다: `친밀도 52 → 47, 신뢰 38 → 38, 단계 2 → 2`.
3. `askQuestions`로 묻는다: 다시 계산 / 취소. 다시 계산이면 스냅샷을 바꾸고 이력에 `recomputed`와 바뀐 수치를 남긴다.
4. "지금부터만"으로 적용했던 이전 규칙들은 이 계산에서 무시된다는 점을 미리보기에 한 줄로 적는다.
5. 저장 실패는 `다시 계산을 저장하지 못했어요: <이유>`, 예상 못한 예외는 `다시 계산하지 못했어요: <이유>`, 성공은 `다시 계산했어요: <바뀐 수치>`, 취소는 `다시 계산을 취소했어요.`로 알린다. 다시 계산으로 단계가 내려가도 더 높은 단계의 대기 제안은 파일에 그대로 둔다(주입은 스냅샷 단계 이하의 확정 서술만 쓰므로 안전). 이 대기는 낡은 것으로 보아 시작 명령으로 띄우지 않고, 현재 단계의 제안이 필요하면 현재 단계 제안으로 바꾼다(4.6). 성공한 뒤에는 단계가 올랐을 수 있어 제안을 다시 확인한다.

### 4.6 단계 서술 제안

1. 스냅샷을 갱신할 때(4.3)와 세션을 시작할 때, 스냅샷 단계가 0보다 크고 "스냅샷 단계 이하에서 확정된 가장 높은 단계"(없으면 0)보다 높으며, 현재 단계 이하의 대기 제안이 없으면 백그라운드에서 Haiku로 스냅샷 단계의 서술을 만든다. 더 높은 단계에만 확정이 있으면(단계가 내려간 경우) 그 확정은 현재 단계를 덮지 않는다. 대기 제안의 단계가 스냅샷 단계보다 높으면 낡은 것이다: 새 제안을 막지 않고, 새 제안이 생기면 그 대기를 바꾼다. 입력: 인격 소개(`summary`·`relationship`·성격), 이전 단계 서술(0단계면 `relationship`), 이전 확정 이후의 기억(`STAGE_PROPOSAL_MEMORIES`개, 중요도·최근 순), 친밀도·신뢰. 출력: `text`(인격과 사용자의 지금 사이를 두세 문장, `STAGE_TEXT_MAX`자), `evidence`(근거 기억 요약 `STAGE_EVIDENCE_MAX`개).
2. 결과를 `pending`에 저장한다. 서술을 만드는 동안 스냅샷 단계가 내려갔으면 대기를 넣지 않는다. 실패 횟수는 디스크가 아직 제안이 필요한 상태일 때만 올린다(다른 창이 이미 대기를 넣었으면 세지 않는다). 단계가 오를 때 `proposalFailures`는 0으로 되돌린다. 실패하면 `proposalFailures`를 올리고 다음 갱신 때 다시 시도한다. `STAGE_PROPOSAL_MAX_FAILURES`번 연속 실패하면 다음 단계에 오를 때까지 포기한다.
3. 현재 단계 이하의 대기 제안이 있으면 다음 세션 시작 때 시작 명령 `/relationship review`를 띄운다(`--resume` 고르기와 겹치면 고르기가 먼저이고, 제안은 다음 세션으로 미룬다). stdin이 TTY가 아니면 답할 사람이 없으니 띄우지 않는다. 낡은 대기(1번)는 띄우지 않지만, `/relationship review`로 직접 열면 그대로 보여 준다.
4. 질문(`askQuestions`): header `관계`, question `<표시 이름>와의 사이가 달라진 것 같아요. 이제 이런 사이로 지낼까요?`, 본문에 서술과 근거, 선택지 `승인` / `다시 쓰기` / `나중에`. 선택지에 없는 직접 쓴 글은 다시 쓰기 요청이다.
   - 승인: `approved`에 넣고(같은 단계는 지우고 새로 넣어 단계 오름차순 유지, `proposalFailures`는 0으로) `pending`을 비운다. `승인했어요. 다음 세션부터 반영돼요.`를 알린다. 현재 단계보다 높은 낡은 대기를 승인했으면 `승인했어요. <N>단계에 오르면 반영돼요.`(N은 제안 단계). 저장하지 못하면 `승인을 저장하지 못했어요: <이유>`. 여러 창이 있을 수 있어, 디스크의 대기 단계가 승인한 제안의 단계와 같을 때만 대기를 비우고 다르면 다른 창의 대기를 남긴다.
   - 다시 쓰기: 요청을 붙여 다시 만들고 같은 질문을 반복한다. 대기가 없으면 `대기 중인 제안이 없어요.`, 새로 쓰는 동안 다른 창이 그 단계를 승인하거나 다른 단계 대기를 넣었으면 덮어쓰지 않고 `다른 창에서 제안이 바뀌었어요.`, 생성·저장 실패는 `서술을 다시 쓰지 못했어요: <이유>`. 새로 쓰는 중 중단(abort)되면 모델 호출을 멈추고 대기를 바꾸지 않으며 `제안은 그대로 두었어요. /relationship review로 다시 볼 수 있어요.`로 끝낸다(이미 한 번 다시 쓴 뒤라면 아래의 새로 쓴 제안 문구).
   - 나중에 또는 취소: `pending`을 그대로 둔다. 다시 쓴 뒤에 중단됐으면 `새로 쓴 제안을 대기로 두었어요. /relationship review로 다시 볼 수 있어요.`
   - 처리 중 예외는 `제안을 처리하지 못했어요: <이유>`로 출력하고 화면을 깨지 않는다.
5. 단계가 내려갔을 때 그 단계에 확정 서술이 있으면 그것을 쓰고 새로 묻지 않는다. 그 단계에 확정 서술이 없으면(더 높은 단계만 확정된 채 내려간 경우) 1번에 따라 그 단계의 제안을 만든다. 내려갔다가 이미 확정된 단계로 다시 오를 때도 묻지 않는다.

### 4.7 주입

- 시스템 append의 인격 소개 단락 뒤에 `## 지금의 관계`를 넣고, 현재 스냅샷 단계 이하에서 확정된 가장 높은 단계의 서술을 쓴다. 숫자는 넣지 않는다.
- 0단계이거나 확정 서술이 없으면 단락을 넣지 않는다(지금과 같은 append). 세션 시작 때만 정하므로 prompt cache는 유지된다.

### 4.8 민감도

런타임은 `rules.sensitivity.events`에 든 이벤트에만 배율을 곱한다: `stressGain × linear(trustToStressGain, 신뢰)`, `dopamineGain × linear(intimacyToDopamineGain, 친밀도)`. 컨디션 배율과 곱한 뒤 `CONDITION_GAIN_RANGE`(0.5~2)로 자른다. 대상이 아닌 이벤트는 컨디션 배율만 쓴다. 관계 값은 세션 중 스냅샷이 갱신되면(4.3) 그때부터 반영한다.

### 4.9 `/relationship`

인격이 열려 있을 때만. 사용자가 직접 보는 화면이라 숫자를 모두 보인다.

```
관계
  친밀도 38 (2단계까지 7) · 신뢰 52
  단계 1: 이제 선배가 바쁠 때 말을 줄여 줄 줄 안다…
  대기 중인 제안: 없음
  최근 관계를 움직인 기억
    12-18 밤새 같이 테스트를 고쳤다 (친밀도 +3, 신뢰 +1)
  적용 중인 규칙: 기본값 + experience.negativeFactor 0.7 (12-20부터)
```

- 수치는 소수점 아래를 버려 보이고(38.9 → 38), 다음 단계까지 남은 양은 올려 보인다(45 − 38.4 → 7). 그래서 "2단계까지 7"이 보이는 동안에는 아직 단계가 오르지 않았다.
- `(…부터)`는 가장 최근 `rulesChanged`의 시각이고, 최근 기억은 원장 마지막 3개다. 확정된 서술이 없으면 `단계 <스냅샷 단계>: 확정된 서술 없음`을 보인다.
- 인격이 없으면 `인격을 켜고(--persona) 실행했을 때만 쓸 수 있어요.`
- `/relationship review`는 대기 제안이 없으면 `대기 중인 제안이 없어요.`
- 관계 기능이 꺼져 있으면(5절 읽기 실패) 그 이유를 알린다.

## 5. 에러 처리

| 상황 | 동작 |
|---|---|
| 관계 파일 없음 | 시작값에서 시작(경고 없음) |
| 관계 파일 JSON·검증 실패 | `.broken`으로 옮기고 시작값에서 시작, 경고 한 번 |
| 관계 파일 읽기 자체 실패(권한 등) | 경고 후 관계 없이 연다(민감도 배율 1, 주입 없음, 저장 안 함). `/relationship`이 이유를 알린다 |
| 규칙 파일 JSON 아님 | 그 파일 무시, 경고 |
| 규칙 항목 범위 밖 | 그 항목만 아래 단계 값, 경고 |
| 기록 출력에 관계 값 없음·범위 밖 | 그 축 0, 기억은 그대로 |
| 원장 저장 실패 | 경고 한 번, 다음 갱신 때 디스크와 다시 합쳐 재시도(원장은 기억 파일과 따로 저장되므로 기억 기록은 막지 않음) |
| 승인·다시 쓰기·다시 계산 저장 실패 | 명령 출력의 이유로만 알리고 경고 줄은 더 내지 않으며, 그 변경은 메모리에도 넣지 않는다(다시 시도할 수 있다) |
| 단계 서술 생성 실패 | `proposalFailures` 증가, 3회 연속이면 그 단계 포기 |
| 관계 처리 중 예외 | 런타임 예외 격리. 기분 턴을 막지 않는다 |

## 6. 테스트

자동 테스트는 실제 API를 부르지 않는다. 가짜 Haiku, 가짜 시계, 임시 디렉터리.

- `rules.ts`: 기본값, 전역·인격별 부분 병합(배열 교체), 항목별 검증과 아래 단계 대체, JSON 아님, 지문 안정성, `linear`.
- `ledger.ts`: 검증, 합치기(경험 id·날짜 중복 없음, 넣은 순서 유지).
- `compute.ts`: 반영량 공식, 음수 배율과 중요도 예외, 하루 상한(양수만), 함께한 날, 0~100 자르기, 단계 오르기(여러 단계)·하향 여유, 같은 규칙에서 증분 = 처음부터 계산, 규칙 변경 기록(수치 불변, 바뀐 항목 문구), 다시 계산 미리보기, 민감도 배율과 컨디션 곱·자르기.
- `store.ts`: 잠금 안 합치기, 두 프로세스 흉내(같은 경험 두 번), 깨진 파일 `.broken`, 읽기 실패, 인격 목록 제외.
- `recordPrompt.ts`·`recorder.ts`: schema·프롬프트에 두 축, 해석(빠짐·범위 밖 → 0), `onRecorded`로 새 경험만 전달.
- `proposal.ts`·`review.ts`: 단계 상승 시 생성, 실패 재시도·포기, 승인·다시 쓰기(직접 쓴 글)·나중에, 다시 계산 확인·취소.
- `tracker.ts`: 저장 재시도, 날짜 순 반영, 제안 생성·실패·포기, 여러 창 경합(승인·다시 쓰기·생성 중 단계 하락·실패 횟수).
- `runtime.ts`: 대상 이벤트에만 배율, 컨디션과의 곱, 그날 첫 사용자 입력에 함께한 날(기계 입력 제외), 스냅샷 갱신 반영.
- `prompt.ts`: 0단계·확정 없음이면 append 불변, 확정 서술이 있으면 `## 지금의 관계`.
- `commands.ts`·`main.ts`: `/relationship`, `review`, `recompute` 문구, 대기 제안이 있을 때 시작 명령, `--resume` 고르기와 겹칠 때.

## 7. 범위 밖

- 이미 쌓인 기억의 관계 변화 소급 판단(이번에는 원장이 비어서 시작).
- 화면 패널·상태 줄 표시.
- 단계 서술을 손으로 고치는 명령(다시 쓰기로 대신).
- 성격 자체를 바꾸는 것(성장 3번).
