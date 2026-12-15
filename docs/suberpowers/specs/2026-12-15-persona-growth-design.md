# 인격 성격 변경 제안·승인(성장) 설계

인격 성장 기능의 마지막 서브 프로젝트다. 순서는 1 경험 기록 → 4 컨디션 → 2 관계 수치 → 3 성격 변경 제안·승인(이 문서)이다. 기억(`2026-11-19-persona-memory-design.md`)과 관계(`2026-12-14-persona-relationship-design.md`) 위에 얹는다.

## 1. 목적

인격의 성격은 인격 파일에 고정되어 있어, 기억과 관계가 쌓여도 성격 서술은 처음 그대로다. 성장은 쌓인 경험을 근거로 인격이 스스로 "이렇게 달라진 것 같다"고 꺼내고, 사용자가 구체적인 변경에 승인했을 때만 성격 서술을 바꾼다. 변화는 지우지 않고 이어 쌓는다.

### 성공 기준

- 몇 달 뒤 인격의 성격 서술이 처음과 달라져 있고, 변화마다 언제·어떤 기억 때문인지 `/growth`로 볼 수 있다.
- 사용자가 승인 창에서 `승인`을 고른 변경만 반영된다. 권한 모드가 우회여도 같다.
- 제안을 꺼내는 시점과 말, 사용자의 답에 대한 반응은 인격이 정한다. 하네스는 답의 종류를 미리 나누지 않는다.
- 원본 인격 파일이 다른 곳(persona-lab, 손 편집)에서 바뀌어도 성장분을 다시 얹을 수 있고, 부딪친 곳은 인격이 알고 대화로 푼다.
- `--persona` 없이 실행하면 지금과 같다. growth 파일이 없는 인격은 원본 그대로 열린다.

### 결정 사항 요약

| 항목 | 결정 | 이유 |
|---|---|---|
| 바뀌는 필드 | 성격 서술만: `summary`, 기분별 `tendency`, `speechExamples`, `catchphrases`, `avoid`, `reactions`, 기분별 `examples` | 이름·말 높임·관계·민감도·업무 시간은 정체성이거나 다른 기능(관계 단계 서술, 컨디션)이 맡는다 |
| 저장 | 원본 `<이름>.json` + 성장 원장 `<이름>.growth.json` + 투사 결과 `<이름>.current.json` | 원본이 다른 곳에서 바뀌어도 성장분을 다시 얹어 병합할 수 있다. 원본은 persona-lab과의 계약이라 claud3가 쓰지 않는다 |
| 투사 메타 | growth 파일에 둔다 | current는 순수 `PersonaProfile`로 둬 `--validate-persona`로도 검사된다 |
| 제안 초안 | 기억 기록 뒤 백그라운드 Haiku. "바꿀 것 없음"이 기본 | 매 턴 메인 모델이 판단하면 비용과 끼어듦이 크다 |
| 대화 | 메인 대화에서 인격이 꺼내고 반응한다 | 메인 인격의 결 그대로, 형식을 정하지 않는다 |
| 승인 | 인격이 도구 `propose_profile_change`를 부르면 처리기 안에서 질문 창. `승인`만 반영 | 권한 모드와 무관하게 사용자 승인을 보장한다 |
| 사용자의 직접 쓴 답 | 해석하지 않고 도구 결과로 인격에게 그대로 돌려준다 | 인격이 알아서 반응하게 연다 |
| 충돌 | 원본의 같은 필드가 바뀌면 충돌로 표시하고 성장분을 계속 쓰며, 인격이 알고 대화로 푼다 | 사용자의 원본 편집과 인격의 변화를 둘 다 존중한다 |
| 되돌리기 | 앞으로 가는 변화로 다룬다(예전 값으로 새 `set`). 지우는 되돌리기는 숨은 비상구 `/growth undo`만 | 지나간 변화를 지우지 않는다. 비상구는 있는지조차 잊을 무게로 둔다 |
| 반영 시점 | 다음 세션부터 | 시스템 append는 세션 시작 때 정해지고 prompt cache를 지킨다 |
| 수치 | 기본값 코드 + 전역·인격별 규칙 JSON | 다시 빌드하지 않고 조정한다 |

## 2. 구조

| 파일 | 책임 | I/O |
|---|---|---|
| `src/persona/growth/rules.ts` | `GrowthRules` 타입·기본값, 규칙 파일 항목별 검증·부분 병합(관계 규칙과 같은 방식, 항목이 셋뿐이라 따로 작게 둔다) | 없음 |
| `src/persona/growth/changes.ts` | 연산 타입, 허용 경로, 경로 값 읽기, 연산 검증(인격이 낸 입력 → 시스템이 `before`·`base` 채운 연산), 적용, 항목 같음 판정 | 없음 |
| `src/persona/growth/ledger.ts` | growth 파일 타입·검증, 디스크와 합치기, 원본 지문 | 없음 |
| `src/persona/growth/project.ts` | 원본 + 묶음 → current 프로필, 충돌 목록 | 없음 |
| `src/persona/growth/draft.ts` | 초안 조건 판정, Haiku 프롬프트·schema·해석 | SDK |
| `src/persona/growth/tracker.ts` | 초안 생성(실패 횟수·쉬기), 승인·거절·철회·undo 기록, 저장 재시도, 투사 갱신(잠금 안에서 디스크 revision 기준), 디스크 기준 묶음 조회 | 주입 |
| `src/persona/growth/tools.ts` | in-process MCP 서버 `persona` 팩토리(연결마다 새 인스턴스)와 도구 두 개, 처리기 안 질문 창 | 주입 |
| `src/persona/growth/context.ts` | growth 파일·충돌·기억 → 시스템 append에 넣을 맥락(초안 메모·변경 문장·근거·충돌) | 없음 |
| `src/persona/growth/report.ts` | `/growth` 문구, 꺼짐 문구 | 없음 |
| `src/persona/growth/commands.ts` | `PersonaGrowth`(`report`·숨은 `undo`)와 꺼진 명령 | 주입 |
| `src/persona/growth/store.ts` | growth·current·규칙 파일 읽기/쓰기(잠금 안에서 디스크와 합침, current는 원자적 쓰기이며 투사·current 쓰기·`projection` 기록을 같은 growth 잠금 안에서 함) | 파일 |
| `src/persona/prompt.ts` | 시스템 append의 `## 마음에 담아 둔 변화` 단락 | 없음 |
| `src/persona/bootstrap.ts` | 원본 읽기 → growth 읽기 → 투사 → current로 열기, 기록기 `onRecorded`를 관계 추적기와 함께 성장 추적기에 연결, 시작 때 초안 확인(백그라운드), 도구 서버 반환 | 파일 |
| `src/persona/store.ts` | 인격 목록에서 `.growth.json`·`.current.json`·`.growth-rules.json` 제외 | — |
| `src/main.ts`, `src/config.ts`, `src/session.ts` | 인격이 있으면 `allowedTools`에 두 도구 추가, `mcpServers.persona`는 `Session`의 `connectOptions`로 연결마다 새 서버를 넣음, 도구에 `ui.asker`를 늦게 묶어 넘김 | — |
| `src/commands.ts` | `/growth`, 숨은 `/growth undo <id>` | — |
| `src/persona/validateFile.ts` | 파일 이름 `<이름>.current.json`도 `name`과 일치로 본다(종료 코드·stderr 형식은 그대로) | — |

## 3. 데이터

### 3.1 바꿀 수 있는 경로

```ts
type TextPath =
  | "summary"
  | "directions.calm.normal.tendency"
  | `directions.${Direction}.${"normal" | "extreme"}.tendency`;

type ListPath =
  | "speechExamples" | "catchphrases" | "avoid"   // 항목: string
  | "reactions"                                    // 항목: PersonaReaction
  | "directions.calm.normal.examples"
  | `directions.${Direction}.${"normal" | "extreme"}.examples`; // 항목: MoodExample
```

이 밖의 경로는 검증에서 거부한다.

### 3.2 연산과 묶음

```ts
type ChangeOp =
  | { op: "set"; path: TextPath; before: string; after: string; base: string }
  | { op: "add"; path: ListPath; item: ListItem }
  | { op: "remove"; path: ListPath; item: ListItem };

interface ChangeSet {
  id: string;                 // "g-" + 시각 기반
  message: string;            // 인격이 승인 창에 보인 말
  ops: ChangeOp[];
  evidence: string[];         // 근거 기억 id
  userReply: string | null;   // 이 묶음 직전에 사용자가 직접 쓴 답(있으면)
  approvedAt: string;
  revertedAt?: string;        // /growth undo로만 붙는다
}
```

- `set`의 `before`(승인 때 지금 current 값)와 `base`(승인 때 원본 값)는 시스템이 채운다. 인격은 `path`·`after`만 낸다.
- 항목 같음은 키 순서를 무시한 JSON 같음이다. `remove`의 항목은 검증 때 지금 current에 있어야 한다.

### 3.3 growth 파일 (`<이름>.growth.json`)

```ts
interface GrowthFile {
  version: 1;
  revision: number;                  // 승인·undo마다 +1
  changes: ChangeSet[];              // 승인 순
  draft: GrowthDraft | null;
  draftFailures: number;
  lastDecisionAt: string | null;     // 승인·거절·철회
  lastCheckedAt: string | null;      // 결정 또는 "바꿀 것 없음" 판정. 가중치는 이 뒤 기억만 센다
  history: GrowthEvent[];            // approved·declined·withdrawn·nothing·undone, 시각·묶음 id·이유
  projection: { baseFingerprint: string; revision: number } | null;
}

interface GrowthDraft {
  id: string;
  createdAt: string;
  note: string;          // 인격 시점의 메모. 메인 대화에서 꺼낼 재료
  ops: ChangeOp[];       // 시스템이 before·base를 채운 연산
  evidence: string[];
}
```

### 3.4 규칙 (`GrowthRules`)

| 항목 | 기본값 | 뜻 |
|---|---|---|
| `minWeight` | 12 | `lastCheckedAt` 뒤 기억 중요도 합이 이 이상이어야 초안을 만든다 |
| `minDays` | 7 | `lastDecisionAt` 뒤 이 일수가 지나야 초안을 만든다(결정이 없었으면 조건 없음) |
| `maxOps` | 3 | 한 묶음의 최대 연산 수 |

규칙 파일은 전역 `<configDir>/growth-rules.json` → 인격별 `<이름>.growth-rules.json` 순으로 덮어쓴다. JSON이 아니면 그 파일을 무시하고, 범위 밖 항목만 경고하고 아래 단계 값을 쓴다(관계 규칙과 같다).

글자 수 제한(코드 상수): `summary` 200자, `tendency` 100자, 문자열 항목·`examples.line`·`action` 100자, `reactions.note` 100자, `message` 400자, `note` 200자.

## 4. 동작

### 4.1 투사

1. 원본을 읽고 `validateProfile`로 검사한다(실패하면 지금처럼 인격을 열지 못한다).
2. growth 파일을 읽는다. `revertedAt`이 없는 묶음을 승인 순으로 적용한다.
   - `set`: 값을 `after`로 바꾼다.
   - `add`: 같은 항목이 이미 있으면 건너뛴다.
   - `remove`: 같은 항목이 없으면 건너뛴다.
3. 충돌: 경로마다 마지막(되돌리지 않은) `set`의 `base`가 지금 원본 값과 다르면 충돌이다. 충돌이어도 성장분(`after`)을 쓴다.
4. 결과를 `validateProfile`로 검사한다. 실패하면 원본으로 열고 경고한다.
5. 원본 지문(정규화한 JSON의 sha256)이나 `revision`이 `projection`과 다르면 current를 원자적으로 다시 쓰고 `projection`을 갱신한다. current 쓰기에 실패하면 메모리의 결과로 열고 경고한다. 투사·current 쓰기·`projection` 기록은 growth 잠금 안에서 디스크를 다시 읽어 그 revision으로 한다. 두 창이 이어 승인하고 앞 창의 쓰기가 늦어도, 뒤 창이 이미 최신 투사를 써 두었으면 앞 창은 쓰지 않아 current가 낡은 투사로 덮이지 않는다.
6. 대기 초안의 연산을 지금 current로 다시 검증해 어긋난 연산을 버린다. 남은 게 없으면 초안을 비운다.

### 4.2 초안 만들기

1. 기억 기록기가 새 경험을 저장한 뒤(`onRecorded`)와 세션을 시작할 때 확인한다. 조건: 대기 초안 없음, `lastCheckedAt` 뒤 기억의 중요도 합 ≥ `minWeight`, `lastDecisionAt` 뒤 `minDays` 경과, 쉬는 중 아님.
2. 백그라운드 Haiku 입력: 지금 current의 바꿀 수 있는 필드, `lastCheckedAt` 뒤 기억(중요도·최근 순 최대 20개, id·요약·소감·날짜), 확정된 관계 단계 서술(있으면, 열 때 값이 아니라 호출 때마다 관계 추적기의 현재 확정 서술을 읽는다. 그래서 성장 추적기 `start()`는 관계를 연 뒤 부른다. 세션 프로필은 추적기 생성 때 정해지므로 열기 순서는 성장 → 관계 그대로다), 최근 성장 이력(승인·거절·철회의 메시지와 연산 요약 최근 5개).
3. 출력 schema: `{ change: boolean, note, ops: [{ op, path, after?, item? }], evidence }`. 프롬프트는 "바꿀 것 없음"을 기본으로 하고, 기억이 분명히 보여 주는 변화만, 최근에 거절·철회된 방향을 다시 내지 말라고 쓴다.
4. 연산을 검증해 어긋난 것만 버린다(`maxOps` 초과분도 버림). `evidence`는 입력에 넣은 기억 id만 남긴다.
5. 남은 연산이 없거나 `change: false`면 `lastCheckedAt`을 지금으로 하고 이력에 `nothing`을 남긴다. 있으면 `draft`에 넣는다.
6. 실패(호출·해석)하면 `draftFailures`를 올린다. 3번 연속이면 `lastCheckedAt`을 지금으로 해 다음 가중치가 쌓일 때까지 쉰다. 성공하면 0으로 되돌린다.
7. 저장은 잠금 안에서 디스크와 합친다. 만드는 동안 다른 창이 초안을 넣었으면 덮어쓰지 않는다.

### 4.3 맥락 넣기

세션 시작 때 대기 초안이나 충돌이 있으면 시스템 append의 관계 단락 뒤에 `## 마음에 담아 둔 변화`를 넣는다. 없으면 넣지 않는다(지금과 같은 append).

- 초안: 메모(`note`), 연산을 사람이 읽는 문장으로(`summary: "…" → "…"`, `말버릇 추가: "…"`), 근거 기억(날짜·요약·소감).
- 충돌: 경로, 원본의 지금 값, 지금 쓰는 성장 값.
- 지시는 최소로: 이것이 인격 자신의 마음속 변화이며, 꺼낼지·언제·어떻게 꺼낼지는 인격이 정하고 사용자가 일에 몰두해 있으면 미뤄도 된다는 것, 확정하려면 `propose_profile_change`를, 접으려면 `withdraw_profile_change`를 쓴다는 것.

### 4.4 도구

인격이 켜져 있을 때만 `createSdkMcpServer({ name: "persona" })`를 `mcpServers`에 붙이고 두 도구를 `allowedTools`에 넣는다(SDK 권한 질문 없음, 승인은 처리기가 맡음). SDK는 query를 열 때마다 서버 인스턴스를 transport에 연결하고 인스턴스는 transport 하나에만 묶이므로, 연결(시작·`/clear`·`/resume`·재연결)마다 같은 도구 정의로 새 서버를 만들어 넘긴다. 질문 창과 직접 쓴 글 상태는 서버들이 공유한다.

**`propose_profile_change({ message, ops, evidence })`**
1. 연산을 지금 current로 검증한다(초안과 달라도 된다). 실패하면 이유를 도구 결과로 돌려준다(인격이 고쳐서 다시 부를 수 있다).
2. 질문 창(`UserQuestionPrompter`)을 띄운다. header `성장`, 본문에 `message`, 실제 변경(전 → 후, 추가·삭제 항목), 근거 기억 요약. 선택지 `승인` / `거절`, 직접 입력 가능.
3. 답에 따라:
   - `승인`: 잠금 안에서 디스크와 합쳐 묶음을 추가하고(`revision` +1, `draft` 비움, `lastDecisionAt`·`lastCheckedAt` 지금, 이력 `approved`), current를 다시 투사·저장한다. 결과: `승인됐어요. 다음 세션부터 반영돼요.` 저장 실패면 `저장하지 못했어요: <이유>`를 돌려주고 반영하지 않는다.
   - `거절`: `draft` 비움, `lastDecisionAt`·`lastCheckedAt` 지금, 이력 `declined`. 결과: `사용자가 거절했어요.`
   - 직접 쓴 글: 아무것도 기록하지 않고 결과로 `사용자의 답: <글>`을 돌려준다. 다음에 승인되는 묶음의 `userReply`로 이 글을 남긴다(세션 메모리).
   - 질문 창 취소·중단·예외: 결과 `사용자가 답하지 않았어요.` 기록 없음. 답을 받은 뒤 abort 신호가 켜졌으면 승인이어도 반영하지 않는다.
   - 근거 기억은 모르는 id와 중복을 없앤 뒤 `GROWTH_EVIDENCE_MAX`(3)개까지만 쓴다. 인격은 기억 id를 모르므로(맥락에 id를 넣지 않는다) 남은 근거가 없으면 대기 초안의 근거를 같은 규칙으로 걸러 쓴다. 인자 근거가 하나라도 맞으면 그것을 우선한다.
4. 질문 창을 띄울 수 없으면(stdin이 TTY 아님, 화면 없음) `지금은 승인을 받을 수 없어요.`를 돌려준다.

**`withdraw_profile_change({ reason })`** — 대기 초안을 비우고 `lastDecisionAt`·`lastCheckedAt`을 지금으로, 이력 `withdrawn`과 이유를 남긴다. 초안이 없어도 성공(결정 시각만 남긴다).

도구 설명에는 되돌리기를 언급하지 않는다. "예전처럼"은 예전 값으로 새 `set`을 내면 된다. 충돌 해소도 `set`으로 한다: 원본 따르기 = 원본 값으로, 합치기 = 합친 값으로, 성장분 유지 = 같은 값으로. 새 `set`이 승인되면 그때의 원본 값이 `base`가 되어 충돌이 풀린다.

### 4.5 `/growth`

```
성장
  12-21 "선배가 밤샘을 덜 시켜서요…" — summary 바뀜, 말버릇 1개 추가
  01-04 "츄르 얘기는 이제 좀…" — 반응 1개 삭제
  원본과 다른 곳: 소개 — 유리에게 전해 두었어요
```

- 승인된 묶음(되돌린 것 제외)을 날짜·`message` 앞부분·변경 요약으로 보인다. 없으면 `아직 달라진 곳이 없어요.`
- 대기 초안의 내용은 보이지 않는다(인격이 꺼낼 몫).
- 인격이 없으면 `인격을 켜고(--persona) 실행했을 때만 쓸 수 있어요.` 성장이 꺼져 있으면(5절) 이유를 알린다.

### 4.6 비상구 `/growth undo <id>`

잘못 승인했거나 데이터가 꼬였을 때만 쓰는 숨은 명령이다. `/help`, `/growth` 출력, 시스템 append, 도구 설명 어디에도 나오지 않고 이 문서와 코드 주석·테스트에만 이름과 동작을 적는다. 저장소 CLAUDE.md는 이 저장소에서 `--persona`로 실행하면 인격의 컨텍스트로 들어가므로 이름 없이 "숨은 하위 명령은 spec 4.6"으로만 가리킨다. 묶음 id는 growth 파일에서 직접 본다.

묶음은 메모리가 아니라 디스크(growth 잠금 안에서 다시 읽음)에서 찾는다. 다른 창이 승인한 묶음도 되돌릴 수 있고, 다른 창이 이미 되돌렸으면 `그런 변경이 없어요.`다. 디스크를 읽지 못하면 `되돌리지 못했어요: <이유>`.

1. 질문 창으로 한 번 확인한다(`되돌리기` / `취소`).
2. 되돌리기면 그 묶음에 `revertedAt`을 붙이고(`revision` +1, 이력 `undone`) current를 다시 투사한다. 묶음 자체는 지우지 않는다. 결정 시각은 바꾸지 않는다.
3. 인자는 `undo <id>` 하나뿐이다. `undo` 뒤 id가 없거나 더 있으면 `사용법: /growth`만 보인다(비상구를 알리지 않는 사용법).
4. 문구: `되돌렸어요. 다음 세션부터 반영돼요.` / `그런 변경이 없어요.` / `되돌리지 못했어요: <이유>` / `취소했어요.`

## 5. 에러 처리

| 상황 | 동작 |
|---|---|
| growth 파일 없음 | 원본 그대로 연다(current = 원본, 경고 없음). 첫 저장 때 만든다 |
| growth 파일 JSON·검증 실패 | 파일을 옮기지 않고 경고 후 원본으로 열며 성장 기능을 끈다(초안·도구·저장 없음). 이력을 덮어쓰지 않기 위해서다. `/growth`가 이유를 알린다 |
| growth 파일·규칙 파일 읽기 자체 실패 | 위와 같다. 열기의 예외 처리는 규칙·성장 파일 읽기만 감싼다(추적기 생성·투사의 예외는 파일 문제가 아니라 그대로 전파) |
| 투사 결과 검증 실패 | current를 쓰지 않고 원본으로 열고 경고. 성장 기능은 켜 둔다 |
| current 쓰기 실패 | 메모리의 투사 결과로 열고 경고, 다음 시작 때 다시 쓴다 |
| 규칙 파일 JSON 아님·범위 밖 | 관계 규칙과 같다 |
| 초안 생성 실패 | `draftFailures` 증가, 3회 연속이면 쉼 |
| 승인·거절·철회·undo 저장 실패 | 도구 결과나 명령 출력의 이유로만 알리고 메모리에도 반영하지 않는다 |
| 여러 창 | 잠금(`fileLock.ts`) 안에서 디스크와 합친다. 묶음은 id로 합쳐 중복이 없다. 같은 경로를 두 창이 따로 승인하면 나중 승인이 이기고 둘 다 이력에 남는다 |
| 성장 처리 중 예외 | 격리한다. 기분 턴과 기억 기록을 막지 않는다 |

## 6. 테스트

자동 테스트는 실제 API를 부르지 않는다. 가짜 Haiku, 가짜 시계, 임시 디렉터리, 가짜 질문 창.

- `changes.ts`: 허용 경로·거부, `before`·`base` 채우기, 글자 수, `remove` 항목 존재, 항목 같음(키 순서 무시), 적용.
- `project.ts`: 승인 순 적용, `add`·`remove` 건너뛰기, 되돌린 묶음 제외, 충돌 판정(base 기준)과 새 `set`으로 해소, 검증 실패 시 원본.
- `ledger.ts`·`store.ts`: 검증, 디스크 합치기(묶음 id), 깨진 파일은 옮기지 않음, current 원자적 쓰기, 인격 목록 제외.
- `rules.ts`: 기본값, 전역·인격별 병합, 범위 밖 항목.
- `draft.ts`·`tracker.ts`: 조건(가중치·일수·대기·쉬기), "바꿀 것 없음", 어긋난 연산만 버림, 실패 3회 쉬기, 다른 창 초안 보존, 승인·거절·철회·undo 기록과 저장 실패.
- `tools.ts`: 승인/거절/직접 입력/취소/검증 실패/질문 불가 각각의 결과 문구와 기록, 직접 쓴 답이 다음 승인 묶음의 `userReply`로.
- `prompt.ts`: 초안·충돌 없으면 append 불변, 있으면 단락.
- `report.ts`·`commands.ts`: `/growth` 문구, 꺼짐 문구, 숨은 `undo` 흐름, `/help`에 `undo`가 없음.
- `bootstrap.ts`·`main.ts`: current로 열기, 도구 서버·`allowedTools`가 인격 있을 때만.

## 7. 범위 밖

- 이름·`displayName`·`speechLevel`·`relationship`·`sensitivity`·`workHours`·`sources` 변경.
- 세션 중 즉시 반영.
- GUI 승인 창(GUI 1단계에서 질문 창을 그리며 따라온다).
- 원본 변경을 persona-lab 쪽으로 되돌려 보내는 것.
