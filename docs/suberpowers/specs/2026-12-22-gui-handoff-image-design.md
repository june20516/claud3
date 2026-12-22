# 이어가기·인수인계·이미지 입력 설계 (spec 3b-2)

로드맵 1단계(GUI) spec 3의 두 번째 묶음 중 뒷부분이다.

| 묶음 | 범위 |
|---|---|
| 3a 뼈대와 대화 창 | 끝남(PR #20) |
| 3b-1 보조 패널과 비용 | 끝남(PR #21) |
| **3b-2 이어가기와 이미지 (이 문서)** | 같은 인격 이어받기(요약), 다른 인격에게 보이는 인수인계, 이전 세션에서 다른 인격과 이어가기, 이미지 입력, roadmap 후속 메모 (a) |
| 3c 관리 창 | 인격·하네스·설정 화면 |

근거 문서:

- GUI PRD: `docs/gui/requirements.md` E3~E6, `docs/gui/screens/sessions.md`(새 대화·보이는 인수인계·같은 인격으로 이어받기·이전 세션), `docs/gui/screens/input-question.md`(첨부)
- spec 3a: `docs/suberpowers/specs/2026-12-17-gui-shell-chat-design.md`(IPC 계약 5절, 대화 창 9절, 시각 디자인 9.9절)
- spec 3b-1: `docs/suberpowers/specs/2026-12-17-gui-side-panel-cost-design.md`

PRD와 이 문서가 다르면 이 문서를 따르고, 다른 곳은 같은 commit에서 PRD를 고친다.

## 1. 목표

- 새 대화를 열 때 지금 대화를 이어받을 수 있다. 같은 인격이면 요약을 이어받고, 다른 인격이면 이전 인격이 인수인계 글을 쓰고 새 인격이 받아 첫 마디를 한다.
- 이전 세션 목록에서 그 세션을 다른 인격에게 넘겨 이어간다.
- 입력창에 이미지를 끌어 놓거나, 붙여넣거나, 📎로 골라 그림으로 보낸다. 다시 연 세션에서도 그림이 썸네일로 보인다.
- 세션 교체 중 보낸 말이 옛 연결로 가 새 세션이 응답 중에 멈추는 문제(roadmap 후속 메모 (a))를 고친다.

## 2. 앞의 결정에서 가져오는 것

- 하네스는 인격(persona)을 모른다. 인격을 바꾸는 일은 GUI main이 대화(호스트)를 닫고 새로 연다(3a).
- 앱이 넣은 입력은 `source: "injected"`이고, 인격 수치(기분·관계)에 반영하지 않으며 화면과 기억 구간에서 뺀다.
- 화면은 `HarnessEvent`와 main이 보낸 메시지만 본다. 파일 읽기·이미지 처리는 main이 한다.
- 디자인은 유자 팔레트와 시안 F "하프 틴트 & 헤어라인"(3a 9.9절). 새 요소도 시안 없이 이 스타일의 면·헤어라인·`--c-*` 변수로 만든다(2026-12-22 결정).
- 화면 문구는 `messages.ts` 한 곳에 키로 둔다.
- 비용은 모든 턴을 `openConversation`이 기록한다(3b-1). 숨은 요약 턴과 인수인계 턴도 그 세션의 턴으로 기록된다.

## 3. 이 spec에서 새로 정한 것

| # | 결정 | 근거 |
|---|---|---|
| D1 | 하네스에는 범용 부품(앱이 넣는 턴 하나 돌리기, 이어받은 글로 세션 시작)만 두고, 요약·인수인계 흐름은 GUI main의 새 모듈 `carryFlow.ts`가 조립한다 | 인격 교체가 끼므로 흐름은 하네스 밖이어야 한다. 하네스는 persona를 모른다 |
| D2 | 같은 인격 이어받기의 요약은 이전 세션의 숨은 턴으로 만든다(별도 모델 호출 아님). 화면에는 "요약 중"만 보이고 그 턴의 이벤트는 그리지 않는다 | 맥락·캐시를 그대로 써 싸고 정확하다. 인수인계와 같은 부품을 쓴다(2026-12-18 사용자 결정) |
| D3 | 다른 인격에게 넘기는 인수인계는 이전 세션의 보이는 턴이다(PRD 그대로) | PRD E5 |
| D4 | 요약 턴과 인수인계 턴은 도구를 쓰지 못하게 막는다 | 글만 쓰는 턴이다. 이 턴에서 파일을 바꾸면 사용자가 모른다 |
| D5 | 이어받은 글은 새 세션 시스템 지침(`systemAppend`) 끝의 `## 이어받은 대화` 문단으로 넣고, 기록 머리 `RecordHeader.carryOver`에도 남긴다. 다시 열면 머리에서 읽어 같은 문단을 다시 넣는다 | 압축해도 사라지지 않고, 다시 열어도 같은 맥락이다 |
| D6 | 앱이 넣은 입력에 종류 `tag`(`carrySummary`·`handoff`·`greeting`)를 붙여 기록한다. `carrySummary` 턴은 응답 글까지 화면·이전 대화·기억 구간에서 뺀다 | 다시 열어도 숨은 요약이 보이지 않게 한다 |
| D7 | 인수인계를 마친 이전 세션 기록 끝에 `handoff_out` 항목(받은 인격과 그 표시 이름)을 남긴다. 타입에는 새 세션 id 자리 `toSessionId`가 있지만 지금은 채우지 않는다. 이전 대화를 다시 그릴 때 구분선 "○○에게 넘겼어요"를 그린다 | 이전 세션만 열어도 어디로 넘어갔는지 보인다 |
| D8 | 다른 인격으로 넘길 때 인수인계 턴을 시작하기 전에 그 인격을 이 창 몫으로 예약한다. 이미 다른 창이 잡았으면 시작하지 않고 그 창으로 옮긴다 | 글을 다 쓴 뒤에 인격을 못 잡는 일을 막는다 |
| D9 | 이미지는 보낼 때 앱 설정 폴더 `attachments/`에 복사본을 두고(내용 지문 이름), 기록에는 그 경로만 남긴다 | 원본이 옮겨져도 다시 연 세션의 썸네일이 남는다(2026-12-18 사용자 결정) |
| D10 | 이미지 준비(형식 확인·줄이기·복사)는 main이 하고, 화면은 바이트를 넘긴다(gif·webp만 화면이 먼저 png로 바꾼다, 7절). 보낼 때 화면은 main이 준 첨부 id만 넘기고, main은 자기가 만든 첨부만 받는다 | 붙여넣은 스크린샷에는 경로가 없다. 화면이 임의 경로를 보내지 못하게 한다 |
| D11 | 이미지 제한: png·jpeg·gif·webp, 원본 20MB 이하, 한 메시지 5장. 긴 변이 1568px을 넘으면 줄이고, 저장 파일이 3.75MB를 넘으면 JPEG(품질 80)로 한 번 더 줄이고 그래도 넘으면 거절 | API 그림 한 장 5MB(base64) 상한 안에 둔다. 1568px은 API가 그 이상을 줄이는 기준이다 |
| D12 | `HarnessSession.replace`는 기록을 읽기 전에 입력 보관 상태로 들어간다 | roadmap 후속 메모 (a) |
| D13 | 썸네일을 눌러 크게 보는 기능은 넣지 않는다 | 이번 범위 밖(YAGNI) |

## 4. 하네스 변경

### 4.1 입력 (`src/harness/runner.ts`)

```ts
export type InjectedTag = "carrySummary" | "handoff" | "greeting";
export type InputImage = { path: string; mediaType: "image/png" | "image/jpeg" };
export type UserInput = {
  text: string;
  source: "human" | "injected";
  images?: InputImage[];   // GUI만 넘긴다. 터미널은 넘기지 않는다
  tag?: InjectedTag;       // source가 injected일 때만
};
```

저장 형식은 png와 jpeg 둘뿐이다. Electron `nativeImage`는 png·jpeg만 읽으므로 gif(첫 프레임)·webp는 화면이 png로 바꿔 넘긴다(7절).

### 4.2 앱이 넣는 턴 (`HarnessSession.runInjectedTurn`)

```ts
runInjectedTurn(text: string, options: { tag: InjectedTag; blockTools: boolean }): Promise<string>
```

- `{ text, source: "injected", tag }`로 보낸다. 턴 중이면 던진다(`BUSY_MESSAGE`). 부르는 쪽이 먼저 멈춘다.
- 그 턴의 본 대화(서브에이전트 아닌) 응답 글을 이어 resolve한다. 글이 비었으면 reject.
- isError `turn_end`, 중단(interrupt), 연결 끊김, 세션 닫힘이면 reject한다(이유 문구를 담은 `Error`). isError `turn_end`에 오류 문구가 있으면 "요청한 턴을 마치지 못했습니다: <원인>"으로 붙인다.
- 교체가 옮길 기록을 읽는 동안(`replacing`)에는 `compact()`·`setModel()`도 바쁨으로 거절하고, `recordHandoffOut`은 교체 중이거나 연결이 없으면 쓰지 않는다.
- `blockTools`면 그 턴 동안 분배기 맨 앞 PreToolUse 처리기가 모든 도구를 `block`한다. 사유는 `INJECTED_TOOLS_BLOCKED_MESSAGE` = "이 요청에서는 도구를 쓰지 않습니다. 글로만 답해 주세요". 이 처리기는 생성자에서 맨 앞에 한 번 등록하고, 턴 표시가 없으면 아무것도 하지 않는다.

### 4.3 이어받은 글 (`CarryOver`)

```ts
export type CarryOver = {
  kind: "summary" | "handoff";
  fromSessionId: string;
  fromPersona?: string;      // 표시 이름이 아니라 인격 이름
  fromDisplayName?: string;  // 카드 문구용
  text: string;
};
```

- `start(resume?, options?: { carryOver?: CarryOver })`, `replace(resume?, options?: { carryOver?: CarryOver })`. `resume`과 `carryOver`를 함께 주면 던진다.
- 새 세션이면 머리 `RecordHeader.carryOver`에 넣고, `systemAppend` 끝에 `carryOverSection(carryOver)`를 붙인다(룰북 → 스킬 → 인격 → 이어받은 대화 순).
- 다시 연 세션은 머리의 `carryOver`로 같은 문단을 만든다.
- `carryOverSection`(순수 함수, `src/harness/carryOver.ts`):
  - summary: `## 이어받은 대화\n\n이전 세션에서 이어지는 대화입니다. 아래는 이전 대화의 요약입니다.\n\n<text>`
  - handoff: `## 이어받은 대화\n\n<fromDisplayName ?? fromPersona ?? "이전 담당"><subjectParticle: 이/가> 남긴 인수인계 글입니다. 이 글을 바탕으로 일을 이어받습니다.\n\n<text>`
- 세션은 연결할 때(새 세션·다시 연 세션 모두) `carryOver`가 있으면 `history`(다시 연 경우) 다음에 `{ type: "carry_over"; carryOver }` 이벤트를 낸다.

### 4.4 기록 (`src/harness/record/types.ts`)

- `RecordHeader.carryOver?: CarryOver`(검증: kind·fromSessionId·text가 글이어야 하고 아니면 그 필드만 버리고 경고 없이 머리는 살린다).
- user 항목에 `images?: string[]`(저장한 복사본 경로)와 `tag?: InjectedTag`. 모르는 tag 값은 버린다.
- 새 항목 `{ type: "handoff_out"; id; at; toPersona: string; toDisplayName?: string; toSessionId?: string }`.
- `HarnessSession.recordHandoffOut(entry)`가 이 항목을 쓴다(기록 파일이 없으면 아무것도 하지 않음).

### 4.5 거르기 (`src/historyFilter.ts`)

- `carrySummary` tag가 붙은 user 항목부터 다음 user 항목 전까지의 assistant·도구 항목은 숨긴다(`isVisibleEntry`에 앞 항목 맥락이 필요하므로 목록을 받는 `visibleEntries(entries)`를 더하고 화면·터미널·기억 구간이 이것을 쓴다).
- `handoff` 턴의 응답 글은 보인다(D3). `greeting` 턴의 응답도 보인다. 두 턴의 user 입력은 injected라 숨는다.
- 기억 구간(`segment.ts`)도 `carrySummary` 턴의 응답을 뺀다. `handoff`·`greeting` 응답은 대화로 남긴다.

### 4.6 교체 중 입력 (D12)

`replace(resume)`는 `openResumable`로 기록을 읽기 전에 연결 전 상태(입력 보관)로 들어간다. 읽기에 실패해 지금 세션을 두면 보관 상태를 풀고 보관한 입력을 지금 연결로 보낸다.

### 4.7 이벤트 (`src/harness/events.ts`)

- `HarnessEvent`에 `{ type: "carry_over"; carryOver: CarryOver }`.
- 이어진 턴임을 알리는 따로의 이벤트는 두지 않는다. 화면은 숨은 턴을 GUI main이 거른 결과만 받는다(6.1절).

## 5. SDK 실행기

- `toUserMessage(input)`: `images`가 있으면 `content`를 블록 배열로 만든다. 그림마다 `{ type: "image", source: { type: "base64", media_type, data } }`, 마지막에 `{ type: "text", text }`. 없으면 지금처럼 글 하나.
- 그림 파일은 보내기 직전에 읽는다. 읽지 못하면 그 입력을 보내지 않고 `error` "그림을 읽지 못해 보내지 않았어요: <파일 이름>"과 isError `turn_end`를 낸다.
- 기록 쪽 `images`는 하네스 세션이 `input.images.map(i => i.path)`로 쓴다.

## 6. GUI main

### 6.1 이어가기 흐름 (`src/gui/main/carryFlow.ts`, Electron을 모름)

의존성은 주입한다: 지금 호스트, 인격 교체(`switchPersona(entry, persona, { carryOver })`), 같은 인격 교체(`host.replaceSession(undefined, { carryOver })`), 인격 예약, 메시지 보내기.

**같은 인격 이어받기** (`newConversation(persona === 지금, carry: true)`)

1. 턴 중이면 화면이 먼저 `ConfirmStop`으로 멈춘다(3a와 같음). 멈추고 시작을 고르면 화면은 대기시킨 말을 보내지 않고 입력창으로 되돌린다(멈춘 턴 끝에 보내지면 흐름이 바쁨으로 실패한다). 글은 입력창에 쓰던 글이 있으면 그 뒤에 줄을 바꿔 잇고(쓰던 글이 `/`로 시작하는 명령이면 합친 글이 명령으로 읽히지 않게 대기 말을 앞에 둔다), 첨부(파일 경로·준비된 그림)는 입력창 칩으로 되살린다. 입력창에 이미 붙인 그림과 합쳐 5장 상한을 넘는 그림은 칩으로 달지 않고 "그림 N장은 5장 제한을 넘어 되돌리지 못했어요. 다시 붙여 주세요" 안내를 낸다. 세션에 기록이 없으면(`window:state`의 `hasRecord` 거짓) 이어받기는 비활성이고, 그래도 이어받기 요청이 오면 main은 이어받지 않는 새 대화로 연다. 이어가기가 도는 동안 main은 같은 창의 새 대화·세션 열기를 무시한다.
2. 호스트를 "숨은 턴" 상태로 두고 `carry:state { phase: "summarizing" }`을 보낸다. 이 동안 호스트는 이 세션의 `session:event`를 화면에 보내지 않는다(비용 기록·인격 런타임은 그대로 받음).
3. `runInjectedTurn(SUMMARY_REQUEST, { tag: "carrySummary", blockTools: true })`.
4. 성공하면 `conversation:reset`을 보낸 뒤 `replaceSession(undefined, { carryOver: { kind: "summary", fromSessionId, text } })`. 새 세션이 `carry_over`를 내고 화면은 맨 위에 "이전 대화 요약" 카드를 그린다. 인격은 첫 마디를 하지 않는다. `carry:state { phase: "idle" }`.
5. 실패하면 `carry:state { phase: "failed", kind: "summary" }`. 화면이 고른 답을 `resolveCarryFailure(choice)`로 받는다: `retry`(3부터), `fresh`(이어받지 않고 빈 새 세션), `cancel`(지금 세션 그대로).

**다른 인격에게 인수인계** (`newConversation(persona !== 지금, carry: true)`, 또는 이전 세션의 "다른 인격과 이어가기")

1. 대상 인격을 예약한다(D8). 다른 창이 잡고 있으면 그 창으로 옮기고 끝낸다.
2. `carry:state { phase: "handoff", toDisplayName }`. 이 턴은 화면에 다른 턴처럼 스트리밍으로 보인다.
3. `runInjectedTurn(handoffRequest(toDisplayName), { tag: "handoff", blockTools: true })`.
4. 성공하면 이전 세션에 `handoff_out`을 쓰고 화면에 구분선을 보이게 `carry:handoffDone { toDisplayName }`을 보낸다. 그다음 `switchPersona(entry, persona, { carryOver: { kind: "handoff", fromSessionId, fromPersona, fromDisplayName, text } })`. 예약은 교체 때 잡음으로 바뀐다.
5. 새 호스트가 세션을 시작하면(`carry_over` → "○○이 남긴 글" 카드) `runInjectedTurn(GREETING_REQUEST, { tag: "greeting", blockTools: false })`로 첫 마디를 시킨다(화면에 보이는 턴, 결과 글은 쓰지 않음). 도구는 막지 않는다.
6. 실패: 인수인계 글 실패·중단이면 `carry:state { phase: "failed", kind: "handoff" }`과 같은 세 선택지(`retry` / `fresh`: 이어받지 않고 그 인격의 빈 새 세션 / `cancel`: 예약을 풀고 지금 세션 그대로). 첫 마디 실패는 세션을 바꾼 채 두고, 대화의 오류 블록에 "다시 시도"를 보인다. 누르면 `retryGreeting()`이 같은 요청을 다시 보낸다.

**이전 세션에서 다른 인격과 이어가기**: 넘길 인격이 다른 창에 있으면 세션을 열기 전에 그 창으로 옮기고 멈춘다. 아니면 그 세션을 지금 창에 연 뒤(`openSession`) 위 인수인계 흐름을 탄다(연 세션이 이미 그 인격이면 멈춘다). 고를 수 있는 인격은 어느 창에도 열려 있지 않은 인격이다(세션의 원래 인격은 빼고).

요청 글(`src/app/carryPrompts.ts`, 순수):

- `SUMMARY_REQUEST`: 새 세션에서 이어갈 수 있게 지금까지의 대화를 요약해 달라는 요청. 담을 것: 목표, 내린 결정과 이유, 지금까지 한 일, 남은 일, 중요한 파일 경로와 명령. 인사나 맺음말 없이 요약만, 도구는 쓰지 말 것.
- `handoffRequest(toDisplayName)`: "<toDisplayName>에게 이 일을 넘깁니다"로 시작해 같은 항목을 담은 인수인계 글을 써 달라는 요청. 받는 쪽에게 말하듯 쓰되 사실을 빠뜨리지 말 것.
- `GREETING_REQUEST`: 시스템 지침의 인수인계 글을 받았다는 인사와 이어갈 일을 짧게 말해 달라는 요청.

### 6.2 인격 예약 (`windowManager.ts`)

- `reservePersona(windowId, persona)` → `{ ok: true } | { ok: false; holder }`. 예약된 인격은 다른 창의 `claimPersona`가 실패한다(그 창을 holder로 돌려줌).
- `releaseReservation(windowId)`. 창이 닫히면 예약도 풀린다. `claimPersona(windowId, 같은 인격)`은 그 예약을 잡음으로 바꾼다.

### 6.3 이미지 준비 (`src/gui/main/attachments.ts`, Electron을 모름)

```ts
createAttachmentStore({ dir, codec: ImageCodec, now })
  prepare(input: { name?: string; bytes: Uint8Array }): Promise<AttachmentResult>   // name이 없으면(붙여넣기) "붙여넣은 그림"
  resolve(id: string): InputImage | undefined   // 이번 실행에서 prepare가 만든 것만
  thumbnail(path: string): Promise<string | undefined>  // data URL, dir 안 실제 경로만
```

- `ImageCodec`은 주입한다(`index.ts`가 Electron `nativeImage`로 만들고, 시험은 가짜): 디코드 → 크기, 줄이기, png·jpeg 인코드.
- 순서: 원본 크기(20MB) → 파일 머리로 형식 확인(png·jpeg·gif·webp) → 디코드(빈 그림이면 "읽을 수 없는 그림이에요") → 긴 변 1568px 초과면 비율 유지로 줄임 → jpeg는 jpeg, 그 밖은 png로 인코드 → 3.75MB 초과면 JPEG 80 → 그래도 초과면 "그림이 너무 커요".
- 저장: `<configDir>/attachments/<YYYY-MM>/<sha256 앞 16자>.<png|jpg>`(같은 내용은 한 파일). 쓰기는 임시 파일 → rename.
- 결과(`AttachmentResult`, `gui/shared/ipc.ts`): `{ ok: true; kind: "image"; id; name; thumb }` 또는 `{ ok: false; name; reason }`. `thumb`는 긴 변 160px png data URL. 화면도 쓰는 상한 `ATTACHMENT_MAX_SOURCE_BYTES`·`ATTACHMENT_MAX_EDGE`·`ATTACHMENT_MAX_PER_MESSAGE`도 `gui/shared/ipc.ts`에 둔다.
- 지우지 않는다(세션 기록이 가리킨다).

### 6.4 IPC 추가 (`src/gui/shared/ipc.ts`)

`AppApi`:

- `newConversation(persona, inNewWindow, carry: boolean)` — 3a 메서드에 인자를 더한다. `inNewWindow`면 `carry`는 무시.
- `continueWithPersona(sessionId, persona)` — 이전 세션에서 다른 인격과 이어가기.
- `resolveCarryFailure(choice: "retry" | "fresh" | "cancel")`, `retryGreeting()`.
- `prepareAttachment({ name?, bytes })` → `AttachmentResult`. 파일 고르기용 메서드는 두지 않는다. 📎는 화면의 파일 입력으로 고르고, 그림은 변환(gif·webp → png, 긴 변 1568px 이하) 뒤 `prepareAttachment`, 그 밖은 `pathForFile`이다(main 대화 상자로 고르면 gif·webp를 읽지 못해 붙여넣기와 결과가 달라진다).
- `send(text, files, imageIds: string[])` — 3a `send(text, files)`(이미지가 아닌 파일 경로를 글 끝에 붙임)에 셋째 인자를 더한다. main은 `resolve`가 모르는 id를 버리고 경고한다.
- `attachmentThumb(path)` → data URL 또는 undefined.
- 끌어 놓은 파일의 경로는 3a의 `pathForFile(file)`(preload의 `webUtils.getPathForFile`)을 그대로 쓴다.

`MainToRenderer`:

- `carry:state` — `{ phase: "idle" } | { phase: "summarizing" } | { phase: "handoff"; toDisplayName } | { phase: "failed"; kind: "summary" | "handoff" }`. 화면을 다시 불러오면(`ready()`) 호스트가 흐름의 지금 상태(`CarryFlow.state()`)를 다시 보내고, history 뒤에 지금 세션의 `carry_over`도 다시 보낸다.
- `conversation:resent` — `{ items: { text; images?; imageIds? }[] }`. 교체 중 보낸 말을 그림 경로와 함께 다시 그린다. `imageIds`는 main 첨부 id로, 그 턴이 실패하면 화면의 "다시 보내기"가 같은 id를 함께 보낸다.
- `carry:handoffDone` — `{ toDisplayName }`
- `greeting:failed` — 첫 마디 실패(오류 블록에 다시 시도)

`isMainToRenderer`와 `ipcArgs.ts` 좁히기를 함께 늘린다.

## 7. 화면

- **새 대화 시트**: "지금 대화 이어받기" 토글(기본 꺼짐). 세션 기록이 없으면 꺼진 채 비활성, 새 창 모드에서는 보이지 않는다.
- **인격 시트**: 이 창이 쓰는 인격에는 "다른 창에서 대화 중" 배지를 붙이지 않는다. "다른 인격과 이어가기"에서 고를 인격이 없으면 "이어갈 다른 인격이 없어요".
- **진행 줄**: `summarizing`이면 "요약 중"(압축 중과 같은 진행 줄 모양). 이어가는 동안(`summarizing`·`handoff`) 입력창은 보내기를 막고 "이어가는 중이에요"를 보인다. Esc는 `interrupt`(→ 실패 시트).
- **실패 시트**: "요약하지 못했어요" / "인수인계를 쓰지 못했어요"와 세 버튼(다시 시도 / 이어받지 않고 새 세션 / 취소).
- **구분선**: `carry:handoffDone`과 이전 대화의 `handoff_out` 항목은 가는 헤어라인 사이 "○○에게 넘겼어요".
- **이어받은 글 카드**: `carry_over` 이벤트로 대화 맨 위에 접힌 카드. summary는 "이전 대화 요약", handoff는 "○○이 남긴 글". 펼치면 전문을 마크다운으로. `conversation:reset`이 지운다. 순서는 main이 `conversation:reset` → `carry_over`로 지킨다.
- **이전 세션 시트**: 항목 메뉴에 "다른 인격과 이어가기". 인격 목록 시트(3a `PersonaSheet`의 고르기 모드)를 열고, 다른 창에 열린 인격은 "다른 창에서 대화 중"으로 비활성.
- **첨부**
  - 3a 입력창(`InputBox.tsx`)의 끌어 놓기·칩을 넓힌다. 끌어 놓기, 붙여넣기(클립보드 그림), 📎 버튼. 📎는 화면의 숨은 `<input type="file" multiple>`이다. 이미지는 바이트를 읽어 `prepareAttachment`(gif·webp는 화면이 canvas로 긴 변 1568px 이하 png로 바꾼 뒤), 이미지가 아닌 파일은 3a처럼 `pathForFile` 경로. 클립보드에 글과 그림이 함께 있으면(표·문서 복사) 글을 붙인다. 붙여넣은 그림은 파일 이름을 넘기지 않는다.
  - 그림이 있던 턴의 "다시 보내기"는 같은 첨부 id를 함께 다시 보낸다(main의 id는 프로세스 동안 유효).
  - 입력창 위 칩: 썸네일(이미지가 아니면 파일 기호)·이름·✕. 준비 중이면 흐린 칩, 실패하면 이유와 ✕만. 준비 중인 그림은 첨부를 싣는 보내기만 막는다(질문의 답·`/` 명령은 보낸다). 원본이 20MB를 넘는 그림은 형식과 상관없이 화면에서 먼저 "그림이 너무 커요" 칩이 된다.
  - 응답 중에 그림만 대기시키면 대기 칩에 "그림 N장"을 보인다. 보내기가 main에 닿지 않으면 그 말의 그림 기다림 표시를 지운다.
  - 5장을 넘는 이미지는 칩을 만들지 않고 "그림은 한 번에 5장까지 보낼 수 있어요".
  - 보내면 이미지 id는 `send`의 `imageIds`로, 이미지가 아닌 파일 경로는 3a처럼 `files`로 보낸다(main이 글 끝에 붙임). 글이 비어 있어도 이미지가 있으면 보낼 수 있다.
  - 보낸 말풍선 위에 썸네일 줄. 다시 연 세션은 기록의 `images` 경로를 `attachmentThumb`로 받는다. 못 받으면 "그림을 찾을 수 없어요" 자리 표시.
  - 3a의 칩 문구 `imageNotYet`("이미지 첨부는 아직 지원하지 않아요")과 이미지를 빼고 보내던 경로를 지운다.
- "○○이 남긴 글"의 조사는 이름 끝 받침에 따라 이/가를 고른다(받침 없으면 "가").
- 대화 리듀서(`chat/state.ts`)는 `carry_over`·구분선·이미지 줄·첫 마디 오류 블록을 항목으로 갖는다. 보조 패널 리듀서는 바뀌지 않는다.

## 8. 터미널

- 이미지·이어가기 기능을 넣지 않는다.
- `historyLines`는 `visibleEntries`를 쓰고, `images`가 있는 user 줄 끝에 "(그림 N장)", `handoff_out`은 "— ○○에게 넘겼어요 —" 한 줄, 다시 연 세션의 `carry_over`는 "이어받은 대화: <앞 80자>" 한 줄.

## 9. 오류 처리

| 상황 | 동작 |
|---|---|
| 요약 턴 실패·중단 | 실패 시트(다시 시도 / 요약 없이 새 세션 / 취소). 취소하면 지금 세션 그대로. 숨은 턴은 기록에 남고 화면에 보이지 않는다 |
| 인수인계 턴 실패·중단 | 실패 시트(다시 시도 / 이어받지 않고 새 세션 / 취소). 취소하면 예약을 풀고 지금 세션 그대로. 쓰던 글은 실패한 턴으로 화면에 남는다 |
| 대상 인격이 다른 창에 열림 | 예약 단계에서 그 창으로 옮기고 시작하지 않는다 |
| 인격 교체 실패(새 인격을 열지 못함) | 3a의 열기 실패 화면. 이전 세션의 `handoff_out`은 남는다 |
| 첫 마디 실패 | 세션은 바뀐 채로, 오류 블록 "다시 시도" |
| 이어가는 중 창 닫힘·앱 종료 | 흐름을 멈추고 예약을 푼다. 숨은 턴은 interrupt |
| 기록 머리 `carryOver`가 깨짐 | 그 필드만 버리고 세션은 연다 |
| 이미지 형식·크기·디코드 실패 | 그 칩에 이유, 보내지 않음 |
| 첨부 쓰기 실패 | 그 칩에 "그림을 저장하지 못했어요" |
| 보낼 때 그림 파일이 사라짐 | 실행기가 그 입력을 보내지 않고 오류(5절) |
| 화면이 모르는 첨부 id를 보냄 | main이 버리고 경고 한 번 |
| 썸네일 경로가 `attachments/` 밖 | 거절(undefined) |

## 10. 테스트

실제 API와 Electron을 쓰지 않는다. 가짜 실행기·가짜 `ImageCodec`·가짜 호스트를 쓴다.

- `runInjectedTurn`: 응답 글로 resolve, isError·interrupt·끊김·닫힘에 reject, 턴 중이면 던짐, `blockTools`면 PreToolUse가 block과 사유, 턴이 끝나면 다시 막지 않음, 기록 user 항목에 `tag`.
- `carryOver`: `systemAppend` 끝 문단, 머리에 기록, 다시 열면 같은 문단과 `carry_over` 이벤트, `resume`과 함께 주면 던짐, 깨진 `carryOver` 필드는 버림.
- 교체 중 입력(D12): 기록을 읽는 사이 보낸 입력이 옛 연결로 가지 않고 새 연결로 간다. 읽기 실패면 지금 연결로 간다.
- 거르기: `carrySummary` 턴 응답 숨김, `handoff`·`greeting` 응답 보임, 기억 구간도 같음.
- 기록: `images`·`tag`·`handoff_out` 읽기·검증.
- SDK 실행기: 그림 블록 순서·media type, 파일을 읽지 못하면 보내지 않고 오류.
- `carryFlow`: 같은 인격(숨은 턴 동안 이벤트를 보내지 않음, reset → replace 순서, 실패 세 선택지), 다른 인격(예약 → 인수인계 → `handoff_out` → 교체 → 첫 마디, 예약 실패면 시작 안 함, 취소면 예약 해제), 첫 마디 실패와 다시 시도, 창 닫힘.
- 창 관리자: 예약이 다른 창의 잡기를 막고, 같은 창의 잡기는 예약을 바꾸고, 창이 닫히면 풀림.
- 첨부: 형식·크기·장 수, 줄이기 기준, JPEG 재인코드, 같은 내용 한 파일, 모르는 id, 썸네일 경로 제한.
- IPC: 새 메시지·인자 좁히기.
- 화면 리듀서: 카드·구분선·진행 상태·이미지 줄·첫 마디 오류. 첨부 칩 상태. 경계 시험(`gui-boundary`)·색 규칙 시험 통과.
- 터미널 `historyLines`: 그림 수, 구분선, 이어받은 대화 줄.

## 11. 문서

- `CLAUDE.md` 구조 표: `runner.ts`·`session.ts`·`record/types.ts`·`historyFilter.ts`·`events.ts`·SDK 실행기·`gui/shared/ipc.ts`·`gui/main/`·`gui/renderer/`·`sessionHistory.ts` 줄을 고치고 `carryOver.ts`·`carryPrompts.ts`·`carryFlow.ts`·`attachments.ts`를 더한다.
- `docs/roadmap.md`: 3b-1 병합(PR #21) 반영, 3b-2 진행, 후속 메모 (a) 해결 표시.
- PRD `sessions.md`·`input-question.md`: spec 3에서 정하기로 한 곳(실행기 턴, 기록 방식, `UserInput` 모양)을 이 문서 결정으로 고친다.
- `probe-results.md`에 "spec 3b-2 사용자 확인" 목록(같은 인격 이어받기, 인수인계, 이전 세션에서 이어가기, 이미지 세 가지 넣기, 다시 연 세션 썸네일).
- `src/gui/renderer/side/CostTab.tsx:12`의 낡은 주석("turn_result마다 늘림")을 고친다.

## 12. 범위 밖

- 썸네일 크게 보기(D13), 첨부 폴더 정리.
- 터미널의 이미지 입력·이어가기.
- 이어받을 때 요약 길이·형식 설정.
- roadmap 후속 메모 (b)(`resendHistory`가 아직 기록되지 않은 줄을 지움)는 다루지 않는다.
