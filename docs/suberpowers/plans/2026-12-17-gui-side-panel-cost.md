# 보조 패널·비용 상세·SD 작업장 Implementation Plan (spec 3b-1)

> **agentic worker에게:** REQUIRED SUB-SKILL: 이 plan을 task 단위로 구현하려면 suberpower:subagent-driven-development(권장) 또는 suberpower:executing-plans를 사용하세요. Step은 추적을 위해 checkbox(`- [ ]`) 문법을 사용합니다.

**Goal:** 대화 창 오른쪽 보조 패널(7탭), 모든 호출의 비용 기록과 비용 탭, SD 작업장, 끌어 옮기는 떠 있는 초상화를 만든다.

**Architecture:** 비용은 코어에서 한 줄씩 기록한다(`src/usageLog.ts`, 기록 래퍼 `createRecordingModelClient`, `openConversation`의 턴 기록). main은 파일 접근·비용 집계를 IPC로 주고, 화면은 하네스 이벤트를 모으는 순수 리듀서 `sidePanelState`로 탭 내용을 만든다. SD 작업장·자석 끌기는 순수 계산 함수 + 얇은 컴포넌트로 나눈다.

**Tech Stack:** TypeScript, Electron 45, electron-vite, React 19, vitest + jsdom + Testing Library

**Spec:** `docs/suberpowers/specs/2026-12-17-gui-side-panel-cost-design.md` (번호 "spec 6.3" 등은 이 문서의 절)

## Global Constraints

- TDD: 테스트를 먼저 쓰고 실패를 확인한 뒤 구현한다. `any`를 쓰지 않는다.
- 자동 테스트에서 실제 API·실제 Electron을 쓰지 않는다. 모델 호출은 `test/fakeModelClient.ts`, Electron 객체는 가짜.
- API 키를 출력하거나 파일·로그에 남기지 않는다.
- 화면 문구는 한국어로 `src/gui/renderer/messages.ts`에 키로만 둔다. 터미널·코어 문구도 한국어.
- 화면 색은 `src/gui/renderer/theme/yuzu.css`의 `--c-*` 변수로만. `styles.css`·`style={{}}`에 색 리터럴 금지(`test/gui/renderer/styleColors.test.ts`).
- 화면(`src/gui/renderer/**`)은 `node:`·`electron`·SDK를 import하지 않고, 다른 `src` 모듈은 `import type`이거나 순수 모듈 목록만(`test/gui-boundary.test.ts`). 이 plan이 새로 화면에서 값으로 import하는 순수 모듈은 없다(가격·집계는 main이 계산).
- 앱 이름을 코드·문구에 박지 않는다.
- 금액은 화면에 늘 `≈ $0.00`(소수 둘째 자리) 모양.
- `prefers-reduced-motion`이면 흔들림·미끄러짐을 끈다.
- 테스트 파일 이름은 기존 관례(`test/<영역>-<이름>.test.ts(x)`)를 따른다.
- 매 task 끝에 `npm test`와 `npm run typecheck`가 통과해야 commit한다.
- commit 메시지 끝 두 줄: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, `Claude-Session: https://claude.ai/code/session_01KrC1eUZub3BS4szunhHKWX`

## Review Focus

1. 터미널과 GUI가 같은 달 파일에 동시에 쓰는 경우 — 줄이 섞이지 않고 집계가 두 프로세스의 줄을 모두 센다(Task 2 테스트: 두 writer 번갈아 쓰기).
2. 같은 턴 비용이 두 번 기록되는 경우(옛 `addUsage` 경로가 남음) — `usage.json` 누적이 턴 금액만큼만 는다(Task 5 테스트).
3. 심볼릭 링크로 프로젝트 밖을 가리키는 파일·폴더 — 트리에는 보이되 열기·읽기는 거절(Task 8 테스트).
4. 창을 아주 작게 줄였다 키운 경우 — 보조 패널이 자동으로 접혔다 다시 펴지고, 사용자가 접은 값은 바뀌지 않는다; 초상화는 영역 안으로 당겨진다(Task 10·15 테스트).
5. 옛 `usage.json`(날짜 칸 없음)에 비용을 더하거나, 날짜 칸이 있는 파일에 더한 뒤에도 `startedOn`이 남는다(Task 2 테스트).

---

### Task 1: 가격 어림 `estimateCost`

**Files:**
- Modify: `src/harness/pricing.ts`
- Test: `test/harness-pricing.test.ts`

**Interfaces:**
- Produces:
  - `export type CostApprox = "family" | "maxPrice" | "noResponse";`
  - `export interface CostEstimate { usd: number; approx?: CostApprox }`
  - `estimateCost(model: string, usage: TokenUsage, table?: PriceTable): CostEstimate`
  - `estimateModelUsageCost(usageByModel: UsageByModel, table?: PriceTable): CostEstimate` (웹 검색 포함, 이유 우선순위 `maxPrice` > `family`)
  - `estimateCostUsd`·`estimateModelUsageCostUsd`는 위 두 함수의 `.usd`를 돌려주는 얇은 함수로 남긴다.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
it("같은 이름·접두어는 어림이 아니다", () => {
  expect(estimateCost("claude-haiku-5-5", usage(1_000_000, 0)).approx).toBeUndefined();
  expect(estimateCost("claude-haiku-5-5-20261201", usage(1_000_000, 0)).approx).toBeUndefined();
});
it("모르는 같은 계열은 그 계열에서 가장 비싼 가격", () => {
  const r = estimateCost("claude-sonnet-9", usage(1_000_000, 0));
  expect(r).toEqual({ usd: maxInputOf("sonnet"), approx: "family" });
});
it("계열도 모르면 칸마다 가장 비싼 단가", () => {
  const r = estimateCost("gpt-x", usage(1_000_000, 1_000_000));
  expect(r.approx).toBe("maxPrice");
  expect(r.usd).toBe(maxOf("input") + maxOf("output"));
});
it("여러 모델이면 maxPrice가 family보다 우선하고 웹 검색을 더한다", () => {
  const r = estimateModelUsageCost({ "claude-opus-9": m(1, 0, 0), "foo": m(1, 0, 2) });
  expect(r.approx).toBe("maxPrice");
});
```

`maxInputOf`·`maxOf`는 테스트 안에서 `DEFAULT_PRICE_TABLE`로 계산하는 도우미. 계열 판정은 이름에서 `opus`·`sonnet`·`haiku`·`fable`·`mythos` 중 가장 앞에 나온 것.

- [ ] **Step 2:** `npx vitest run test/harness-pricing.test.ts` → FAIL (`estimateCost` 없음)
- [ ] **Step 3:** 구현. 찾기 순서는 spec 6.3(같은 이름 → 가장 긴 접두어 → 계열 최댓값 → 칸별 최댓값). 지금의 "모르면 Opus 5.5" 대체를 없앤다. 기존 테스트 중 그 대체를 기대하던 것은 새 규칙으로 고친다.
- [ ] **Step 4:** 같은 명령 → PASS, `npm test` → PASS
- [ ] **Step 5:** Commit `feat: 가격 어림을 같은 계열·가장 비싼 단가 순서로 바꾸고 이유를 돌려준다`

### Task 2: 호출 기록 `usageLog`와 `usage.json` 날짜

**Files:**
- Create: `src/usageLog.ts`
- Modify: `src/usageStore.ts`
- Test: `test/usageLog.test.ts`, `test/usageStore.test.ts`(없으면 만든다)

**Interfaces:**
- Consumes: `CostApprox`(Task 1), `UsageByModel`(`src/harness/events.ts`)
- Produces (`src/usageLog.ts`):
  - `export type UsageKind = "turn" | "persona" | "personaResearch" | "rulebookMerge";`
  - `PersonaPurpose`는 `src/harness/model/client.ts`에 정의하고(`export type PersonaPurpose = "toneJudge" | "reactionJudge" | "memoryRecord" | "stageProposal" | "growthDraft" | "conditionSheet" | "personaGenerate";`) 여기서 import한다(하네스가 앱 모듈을 import하지 않게).
  - `export interface UsageCall { at: string; sessionId?: string; kind: UsageKind; purpose?: PersonaPurpose; models: UsageByModel; usd: number; approx?: CostApprox }`
  - `usageLogPath(dir: string, date: Date): string` → `<dir>/usage/YYYY-MM.jsonl`(로컬 달)
  - `appendUsageCall(call: UsageCall, dir: string): Promise<void>` (줄 하나를 `appendFile` 한 번, 프로세스 안 대기열)
  - `parseUsageLines(text: string, onBroken: () => void): { calls: UsageCall[]; consumed: number }` — `consumed`는 끝까지 읽은 완전한 줄의 바이트 수(마지막 줄이 `\n`으로 끝나지 않으면 그 앞까지, `onBroken` 부르지 않음). 깨진 중간 줄은 건너뛰고 `onBroken`.
  - `recordCall(call: UsageCall, dir: string, onWarning: (m: string) => void): Promise<void>` — `appendUsageCall` + `addUsage(call.usd)`. 둘은 따로 시도하고 실패는 각각 경고(로그 쓰기 실패 경고는 프로세스당 한 번, 문구 `"비용 기록을 쓰지 못했습니다: <이유>"`).
  - `onUsageCall(listener: (call: UsageCall) => void): () => void` — 같은 프로세스에서 기록된 줄 알림(main의 `cost:summary`용).
- Produces (`src/usageStore.ts`):
  - `UsageSnapshot`에 `startedOn?: string`(`YYYY-MM-DD`)
  - `resetStartingCredit(usd: number, today: string, dir?: string): Promise<UsageSnapshot>` — `{ startingCreditUsd: usd, spentUsd: 0, startedOn: today }`, `usd`가 유한한 0 이상이 아니면 던진다.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
it("달별 파일에 한 줄씩 쓰고 다시 읽는다", async () => { /* 두 줄 쓰고 parseUsageLines로 같은 두 개 */ });
it("반쯤 쓴 끝 줄은 consumed에 넣지 않고 경고하지 않는다", () => {
  const r = parseUsageLines('{"at":"…"}\n{"at":', onBroken);
  expect(r.calls).toHaveLength(1); expect(r.consumed).toBe(Buffer.byteLength('{"at":"…"}\n')); expect(onBroken).not.toHaveBeenCalled();
});
it("깨진 중간 줄은 건너뛰고 onBroken", () => { /* "x\n{정상}\n" */ });
it("두 writer가 번갈아 써도 줄이 섞이지 않는다", async () => { /* Promise.all로 50줄씩, 다시 읽어 100개 */ });
it("recordCall은 usage.json 누적에도 더하고 startedOn을 지킨다", async () => {
  await resetStartingCredit(50, "2026-12-01", dir);
  await recordCall(call({ usd: 1.5 }), dir, warn);
  expect(await readUsage(dir)).toEqual({ startingCreditUsd: 50, spentUsd: 1.5, startedOn: "2026-12-01" });
});
it("옛 usage.json(날짜 없음)은 그대로 읽고 더해도 날짜가 생기지 않는다", async () => {});
it("resetStartingCredit은 음수·NaN을 거절한다", async () => {});
it("onUsageCall 구독자는 기록된 줄을 받는다", async () => {});
```

- [ ] **Step 2:** `npx vitest run test/usageLog.test.ts test/usageStore.test.ts` → FAIL
- [ ] **Step 3:** 구현. `parseSnapshot`이 `startedOn`(날짜 형식만)을 보존하도록 고친다. 줄 검증은 `unknown`에서 좁힌다(`models` 값마다 다섯 칸 숫자).
- [ ] **Step 4:** PASS, `npm test` PASS
- [ ] **Step 5:** Commit `feat: 호출 단위 비용 기록과 시작 잔액 날짜를 더한다`

### Task 3: 모델 호출 `purpose`와 기록 래퍼

**Files:**
- Modify: `src/harness/model/client.ts`, `src/harness/model/anthropic.ts`
- Create: `src/app/recordingModelClient.ts`
- Test: `test/harness-model-anthropic.test.ts`, `test/app-recordingModelClient.test.ts`

**Interfaces:**
- Consumes: `estimateCost`(Task 1), `UsageCall`·`PersonaPurpose`·`recordCall`(Task 2)
- Produces:
  - `StructuredRequest.purpose: ModelCallPurpose` (필수), `export type ModelCallPurpose = PersonaPurpose | "rulebookMerge";` (`PersonaPurpose`는 Task 2에서 `client.ts`에 둔 것)
  - `ModelCallError`에 `readonly usage?: TokenUsage`(생성자 셋째 인자). anthropic 클라이언트는 응답이 있을 때 넣는다.
  - `createRecordingModelClient(inner: ModelClient, ctx: { sessionId: () => string | undefined; record: (call: UsageCall) => void; now?: () => Date }): ModelClient`
  - `noResponseEstimate(request: StructuredRequest): CostEstimate` — 입력 토큰 = `system`·`prompt`·`JSON.stringify(schema)` 글자 수(코드 포인트) 합, 출력 = `maxTokens`, `approx: "noResponse"`.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
it("성공하면 kind persona·purpose·세션 id·모델 사용량으로 한 줄", async () => {
  const client = createRecordingModelClient(fake.ok({ usage: u(10, 5), costUsd: 0.1 }), { sessionId: () => "s1", record });
  await client.structured(req({ purpose: "toneJudge", model: "claude-haiku-5-5" }));
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ kind: "persona", purpose: "toneJudge", sessionId: "s1", usd: 0.1, models: { "claude-haiku-5-5": { ...u(10, 5), webSearchRequests: 0 } } }));
});
it("rulebookMerge는 kind rulebookMerge, purpose 없음", async () => {});
it("ModelCallError는 그 비용·사용량으로 한 줄 적고 같은 오류를 던진다", async () => {});
it("abort 등 그 밖의 예외는 noResponse 어림으로 한 줄 적고 같은 예외를 던진다", async () => {});
it("세션 id가 없으면 sessionId 칸이 없다", async () => {});
it("가격표에 없는 모델의 성공 호출은 approx를 싣는다", async () => {}); // estimateCost로 다시 계산
```

anthropic 테스트: `max_tokens`로 끝난 응답의 `ModelCallError.usage`가 응답 토큰과 같은지.

- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현. 래퍼는 금액을 `inner` 결과의 `costUsd`가 아니라 `estimateCost(request.model, usage)`로 다시 계산해 `approx`를 얻는다(`costUsd`와 같은 값). `record` 예외는 삼킨다. 이 task에서 `purpose` 필수화로 깨지는 호출처 일곱 곳은 Task 4에서 고치므로, 이 task에서는 각 호출처에 해당 `purpose` 값만 넣어 컴파일을 맞춘다: `actions.ts`의 대상 판단 `toneJudge`·행동 반응 `reactionJudge`, `memory/recorder.ts` `memoryRecord`, `relationship/proposal.ts` `stageProposal`, `growth/draft.ts` `growthDraft`, `condition/create.ts` `conditionSheet`, `persona/create.ts` `personaGenerate`, `import/rulebookMerge.ts` `rulebookMerge`. 각 호출처 테스트에 `purpose` 값을 확인하는 단언 하나씩.
- [ ] **Step 4:** PASS, `npm test`·`npm run typecheck` PASS
- [ ] **Step 5:** Commit `feat: 모델 호출에 종류를 싣고 모든 호출을 한 줄씩 기록하는 래퍼를 더한다`

### Task 4: 인격 쪽 `onCost` 없애고 래퍼로 기록

**Files:**
- Modify: `src/app/services.ts`, `src/app/conversation.ts`, `src/app/personaCreator.ts`, `src/gui/main/personaCreate.ts`, `src/persona/bootstrap.ts`, `src/persona/actions.ts`, `src/persona/memory/recorder.ts`, `src/persona/relationship/proposal.ts`, `src/persona/growth/draft.ts`, `src/persona/condition/create.ts`, `src/persona/create.ts`, `src/usageStore.ts`(`recordUsageInBackground` 삭제)
- Test: 각 모듈의 기존 테스트, `test/app-conversation.test.ts`, `test/app-personaCreator.test.ts`, `test/gui-personaCreate.test.ts`

**Interfaces:**
- Consumes: `createRecordingModelClient`(Task 3), `recordCall`(Task 2)
- Produces:
  - `AppServices.modelClient` 삭제. 대신 `AppServices.modelClientFor(sessionId: () => string | undefined): ModelClient`(기록 래퍼, `record`는 `recordCall(call, configDir, onWarning)`를 기다리지 않고 부름). `importDeps(cwd).model`도 `modelClientFor(() => undefined)`.
  - `AppServices.recordCall(call: UsageCall): void` (같은 기록 함수, 턴·조사 기록용)
  - `PersonaCreateDeps.onResearchCost: (models: UsageByModel, usd: number) => void` (`onCost` 대체). 조사 세션의 `turn_end`마다 그 턴 사용량(`{ [event.model]: { ...event.usage, webSearchRequests: 0 } }`)과 금액으로 한 번, 끝날 때 아직 보고하지 않은 `liveUsage`가 있으면 그것으로 한 번.
  - `PersonaCreatorDeps`: `onCost` 대신 `recordResearch: (models: UsageByModel, usd: number) => void`. `personaCreator`가 `onResearchCost`에 이어 준다. conversation과 GUI `personaCreate.ts`는 이것을 `recordCall({ kind: "personaResearch", sessionId(대화면 그 세션 id, 시작 창이면 없음), … })`로 잇는다.
  - 인격 모듈의 `onCost` 인자·필드는 모두 없앤다(`bootstrap` deps, `createReactionJudge`·`createToneJudge`·`createStageProposalModel`·`createGrowthDraftModel`·`createRecordModel` 등의 둘째 인자).

- [ ] **Step 1: 실패하는 테스트 작성** — `test/app-conversation.test.ts`에:

```ts
it("인격 호출은 이 대화의 세션 id로 기록된다", async () => {
  // fake ModelClient를 services에 주입, 대상 판단을 일으키는 입력을 보낸 뒤 recordCall 스파이가 kind persona, sessionId === conversation.session.sessionId
});
it("인격 만들기 조사는 턴마다 personaResearch 한 줄", async () => {});
```

`createAppServices` 옵션 `modelClient?`는 테스트 주입용으로 남기되(래핑 전 inner), 서비스 밖으로는 래핑한 것만 나간다.

- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현. 인격 모듈 테스트에서 `onCost` 스파이를 쓰던 단언은 지우고(비용 기록 책임이 래퍼로 옮겨 감), Task 3에서 넣은 `purpose` 단언은 둔다.
- [ ] **Step 4:** `npm test`·`npm run typecheck` PASS. `rg -n 'onCost|recordUsageInBackground' src` 결과 없음.
- [ ] **Step 5:** Commit `refactor: 인격 쪽 비용 기록을 모델 호출 기록 래퍼 한 곳으로 모은다`

### Task 5: 턴 사용량과 턴 기록을 앱 코어로

**Files:**
- Modify: `src/harness/events.ts`, `src/harness/session.ts`, `src/app/conversation.ts`, `src/main.ts`, `src/ui/runOptions.ts`, `src/ui/plain.ts`, `src/ui/ink/App.tsx`, `src/gui/main/conversationHost.ts`
- Test: `test/harness-session.test.ts`, `test/app-conversation.test.ts`, `test/main.test.ts`, `test/gui-conversationHost.test.ts`, plain·ink 관련 기존 테스트

**Interfaces:**
- Consumes: `estimateModelUsageCost`(Task 1), `AppServices.recordCall`(Task 4)
- Produces:
  - `turn_result`에 `usageByModel?: UsageByModel`(실행기 `turn_end`의 값 그대로).
  - `Conversation.usageAfterTurn(): Promise<UsageSnapshot>` — 마지막 턴 기록(`usage.json` 더하기 포함)이 끝난 뒤의 스냅숏.
  - `UiRunOptions.recordUsage` → `usageAfterTurn: () => Promise<UsageSnapshot>`로 이름·뜻을 바꾼다(화면은 더하지 않고 읽기만).
  - `openConversation`은 세션 이벤트를 구독해 `turn_result`마다 `recordCall({ kind: "turn", sessionId, models, usd, approx })`. `models`는 `usageByModel`, 없으면 `{ [model]: { ...usage, webSearchRequests: 0 } }`. 금액·이유는 `estimateModelUsageCost(models)`.
  - GUI 호스트의 `afterTurn`은 `addUsage`를 부르지 않는다.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
it("turn_result는 실행기의 usageByModel을 싣는다", () => {}); // harness-session
it("턴마다 kind turn 한 줄, 오류 턴도", async () => {}); // app-conversation
it("usage.json 누적은 턴 금액만큼만 는다(두 번 더하지 않음)", async () => {
  // GUI 호스트로 한 턴: usage.json spentUsd === 턴 금액
});
it("터미널 plain은 턴 뒤 usageAfterTurn 스냅숏으로 잔액 줄을 그린다", async () => {});
```

- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `npm test`·`npm run typecheck` PASS. `rg -n 'addUsage\(' src` 결과는 `src/usageLog.ts`·`src/usageStore.ts`만.
- [ ] **Step 5:** Commit `feat: 턴 비용 기록을 앱 코어로 옮기고 모델별 사용량을 기록한다`

### Task 6: 비용 집계 `costSummary`

**Files:**
- Create: `src/gui/main/costSummary.ts`
- Test: `test/gui-costSummary.test.ts`

**Interfaces:**
- Consumes: `parseUsageLines`·`usageLogPath`·`UsageCall`(Task 2), `readUsage`(`src/usageStore.ts`)
- Produces (`src/gui/shared/ipc.ts`에 타입을 두고 여기서 채움 — 타입 정의는 이 task에서 `ipc.ts`에 더한다):
  - `export interface CostRow { at: string; models: { model: string; sent: number; received: number; usd: number; approx?: CostApprox }[]; usd: number; approx?: CostApprox; persona?: { count: number; usd: number; byPurpose: { purpose: string; count: number; usd: number }[] } }` — `sent` = input+cacheRead+cacheWrite, `received` = output. `CostApprox`는 `import type`.
  - `export interface CostDetail { sessionUsd: number; todayUsd: number; monthUsd: number; startingCreditUsd: number; remainingUsd: number; startedOn?: string; rows: CostRow[]; readFailed: boolean }`
  - `export interface CostBrief { sessionUsd: number; todayUsd: number; remainingUsd: number }`
  - `createCostReader(params: { dir: string; now: () => Date; onWarning: (m: string) => void }): { detail(sessionId: string | undefined): Promise<CostDetail>; brief(sessionId: string | undefined): Promise<CostBrief> }`
  - 파일마다 `{ size, consumed, calls }` 캐시. 크기가 그대로면 읽지 않고, 늘었으면 `consumed`부터 읽고, 줄었으면 처음부터. 깨진 줄 경고는 파일마다 한 번(`"비용 기록 <파일 이름>에 읽지 못한 줄이 있어 건너뛰었습니다"`).
  - 세션 줄은 이번 달과 지난달 파일에서 찾고, 오늘·이번 달은 이번 달 파일만. 오늘은 로컬 날짜 기준.
  - `rows`: `kind: "turn"` 줄마다 하나(시각순). 그 앞 턴 뒤부터 이 턴까지 사이의 같은 세션 `kind: "persona"` 줄은 이 줄의 `persona`로 묶는다(spec 6.5 "다음 턴 줄 아래"). 마지막 턴 뒤의 인격 줄은 `models` 빈 배열·`usd` 0인 마지막 줄의 `persona`로.
  - `sessionId`가 없거나 줄이 없으면 세션 합계 0, `rows` 빈 배열.
  - 기록 폴더를 읽지 못하면(ENOENT 아닌 오류) `readFailed: true`.

- [ ] **Step 1: 실패하는 테스트 작성** — 임시 폴더에 줄을 써 두고:

```ts
it("세션·오늘·이번 달 합계와 잔액", async () => {});
it("세션 밖 줄은 오늘·이번 달에만", async () => {});
it("턴 사이 인격 호출을 다음 턴 줄에 묶고 종류별로 센다", async () => {});
it("늘어난 부분만 읽는다(같은 크기면 readFile을 부르지 않음)", async () => {}); // fs 주입 또는 스파이
it("파일이 줄면 처음부터 다시 읽는다", async () => {});
it("지난달 파일의 같은 세션 줄도 세션 합계에 넣는다", async () => {});
it("깨진 줄 경고는 파일마다 한 번", async () => {});
```

- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS
- [ ] **Step 5:** Commit `feat: 비용 기록을 세션·오늘·이번 달로 집계한다`

### Task 7: IPC 계약·앱 상태 넓히기

**Files:**
- Modify: `src/gui/shared/ipc.ts`, `src/gui/preload/index.ts`, `src/gui/main/ipcArgs.ts`, `src/gui/main/appState.ts`, `src/gui/main/menu.ts`
- Test: `test/gui-ipc.test.ts`, `test/gui-ipcArgs.test.ts`, `test/gui-appState.test.ts`, `test/gui-menu.test.ts`

**Interfaces:**
- Consumes: `CostDetail`·`CostBrief`(Task 6)
- Produces (`ipc.ts`):
  - `export type SideTab = "summary" | "diff" | "files" | "generated" | "work" | "cost" | "plan";`
  - `export type SummaryBlockId = "diff" | "work" | "cost" | "generated" | "files" | "plan";`
  - `PanelsState`에 `sideWidth: number; sideCollapsed: boolean; sideTab: SideTab; summaryBlocks: { id: SummaryBlockId; collapsed: boolean }[]; portrait: { x: number; y: number }`
  - `export interface DirEntry { name: string; path: string; isDir: boolean; ignored: boolean }`, `export interface DirListing { entries: DirEntry[]; more: number }`
  - `export type FileView = { kind: "text"; text: string; language?: string } | { kind: "image"; dataUrl: string } | { kind: "hidden"; reason: "tooLarge" | "binary" } | { kind: "error"; reason: "outside" | "unreadable" }`
  - `AppApi`에 `listDir(path: string): Promise<DirListing | { error: "outside" | "unreadable" }>`, `readFile(path: string): Promise<FileView>`, `openPath(path: string): Promise<boolean>`, `revealPath(path: string): Promise<boolean>`, `pathsExist(paths: string[]): Promise<boolean[]>`, `costDetail(): Promise<CostDetail>`, `setStartingCredit(usd: number): Promise<{ ok: true } | { ok: false; message: string }>`. `INVOKE_CHANNELS`에 더한다.
  - `MainToRenderer`에 `{ channel: "tool:created"; toolUseId: string }`, `{ channel: "cost:summary"; cost: CostBrief }`. `isMainToRenderer` 검증도.
  - `WindowState`의 `sessionCostUsd`·`totalCostUsd`는 없앤다(상태 줄은 `cost:summary`를 쓴다, Task 13).
  - `UiOpenTarget`·`UiMenuAction`에 `"toggleSidePanel"`; 메뉴 "보기 > 보조 패널" `accelerator: "Alt+CmdOrCtrl+B"`.
  - 기본값 상수 `DEFAULT_PANELS`를 `ipc.ts`로 옮겨 main(`appState.ts`)과 화면(`ChatWindow.tsx`)이 함께 쓴다: `sideWidth: 360`, `sideCollapsed: false`, `sideTab: "summary"`, `summaryBlocks` 순서 diff·work·cost·generated·files·plan 모두 펼침, `portrait: { x: 0, y: 0 }`.
  - `mergeSummaryBlocks(saved: unknown): { id: SummaryBlockId; collapsed: boolean }[]` (`ipc.ts`, 순수): 모르는 id·중복은 버리고 빠진 id는 기본 순서대로 끝에.
- `appState.ts`의 `parseAppState`는 새 항목을 항목마다 검증(`sideWidth` 양수, `sideTab` 목록 안, `portrait` 0~1 숫자 둘)하고 틀리면 그 항목만 기본값과 기존 경고 형식.
- `ipcArgs.ts`: `path`는 비어 있지 않은 문자열, `paths`는 문자열 배열(최대 500), `usd`는 유한한 0 이상.

- [ ] **Step 1: 실패하는 테스트 작성** — `mergeSummaryBlocks`(모르는 id·빠진 id·중복), `parseAppState` 새 항목(깨진 값은 그 항목만 기본), `isMainToRenderer`(두 메시지), 인자 좁히기, 메뉴 항목과 단축키.
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현. preload는 새 invoke 이름만 더하면 된다(목록에서 만든다면 변경 없음).
- [ ] **Step 4:** `npm test`·`npm run typecheck` PASS (`WindowState` 필드 제거로 깨지는 화면 코드는 상태 줄에서 비용 표시를 잠시 빼서 맞추고, Task 13에서 다시 그린다)
- [ ] **Step 5:** Commit `feat: 보조 패널·비용·파일 접근 IPC 계약과 앱 상태를 넓힌다`

### Task 8: main 파일 접근과 비용·생성물 연결

**Files:**
- Create: `src/gui/main/fileAccess.ts`
- Modify: `src/gui/main/conversationHost.ts`, `src/gui/main/index.ts`
- Test: `test/gui-fileAccess.test.ts`, `test/gui-conversationHost.test.ts`

**Interfaces:**
- Consumes: Task 6 `createCostReader`, Task 7 타입, Task 2 `onUsageCall`·`resetStartingCredit`
- Produces:
  - `createFileAccess(params: { root: string; checkIgnored?: (root: string, paths: string[]) => Promise<Set<string>>; shell: { openPath(p: string): Promise<string>; showItemInFolder(p: string): void } }): { listDir(path): Promise<DirListing | { error }>; readFile(path): Promise<FileView>; openPath(path): Promise<boolean>; revealPath(path): Promise<boolean>; pathsExist(paths): Promise<boolean[]> }`
  - 안쪽 판정: `realpath`(없는 경로면 가장 가까운 있는 부모의 realpath에 나머지를 붙임)가 `realpath(root)`와 같거나 그 아래. 밖이면 `{ error: "outside" }`/`{ kind: "error", reason: "outside" }`/`false`. 트리 항목 자체는 링크여도 목록에 보인다(열 때 판정).
  - `listDir`: `.git` 숨김, 이름순(폴더 먼저), 최대 2,000개와 `more`. `checkIgnored` 기본은 `git check-ignore --stdin -z`(cwd root, 실패하면 빈 집합).
  - `readFile`: 1,048,576바이트 초과 `tooLarge`, 첫 8,000바이트에 NUL이 있으면 `binary`, 확장자 png·jpg·jpeg·gif·webp·svg는 `image`(data URL, 크기 상한 같음), 그 밖 텍스트(`language`는 확장자).
  - 호스트: `tool_start`(name `Write`) 이벤트를 화면에 보내기 전에 `input.file_path`(cwd 기준 절대 경로)가 없으면 `tool:created`를 먼저 보낸다. 확인은 동기(`existsSync`)로 해서 이벤트 순서를 지킨다.
  - 호스트: `onUsageCall` 구독, 이 창 세션 id 줄이나 세션 밖 줄을 받으면 1,000ms 모아 `cost:summary`(`brief`). 턴 뒤에도 보낸다. 닫히면 구독 해제.
  - `index.ts`: 새 IPC 메서드를 창의 호스트·`fileAccess`(창 cwd의 프로젝트 루트 `findProjectRoot`)에 잇는다. `setStartingCredit`는 `resetStartingCredit(usd, 오늘)` 뒤 열린 모든 창에 `cost:summary`.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
it("프로젝트 밖 경로는 거절", async () => {});
it("밖을 가리키는 심볼릭 링크는 목록에는 있고 읽기·열기는 거절", async () => {});
it("2,000개 상한과 more", async () => {});
it("1MB 초과·NUL·이미지 판정", async () => {});
it("check-ignore 실패면 흐리게 하지 않는다", async () => {});
it("새 파일 Write면 tool:created가 session:event보다 먼저", () => {}); // conversationHost
it("있는 파일 Write면 tool:created 없음", () => {});
it("세션 줄 기록 뒤 1초 안에 cost:summary 한 번", async () => {}); // fake timers
```

- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS, `npm test`·`npm run typecheck`
- [ ] **Step 5:** Commit `feat: main에 프로젝트 파일 접근과 생성물 판정·비용 알림을 더한다`

### Task 9: 화면 리듀서 `sidePanelState`

**Files:**
- Create: `src/gui/renderer/side/state.ts`
- Test: `test/gui-side-state.test.ts`

**Interfaces:**
- Consumes: `HarnessEvent`, `RecordEntry`(`import type`), `editDiff`(`src/diffModel.ts`, 순수)
- Produces:
  - `export interface EditRecord { toolUseId: string; path: string; at: number; tool: string; input: Record<string, unknown>; status: "running" | "ok" }`
  - `export interface AgentView { agentId: string; parentAgentId?: string; description: string; status: "running" | "done" | "failed"; startedAt: number; endedAt?: number; tools: { toolUseId: string; name: string; summary: string; status: "running" | "ok" | "error" }[] }`
  - `export interface SidePanelState { cwd: string; edits: EditRecord[]; read: string[]; generated: { path: string; at: number }[]; todos: { text: string; status: TodoStatus }[]; agents: AgentView[]; plan?: string; turnOpen: boolean }`
  - `export type SideAction = { type: "event"; event: HarnessEvent; at: number } | { type: "created"; toolUseId: string } | { type: "plan"; text: string } | { type: "reset" } | { type: "cwd"; cwd: string }`
  - `initialSideState(cwd: string): SidePanelState`, `reduceSide(state, action): SidePanelState`
  - 도우미: `editedFiles(state): { path: string; count: number; added: number; removed: number; lastAt: number }[]`(최근순), `editsOf(state, path): EditRecord[]`(시각순), `touched(state): { read: Set<string>; edited: Set<string> }`
- 규칙(spec 4.3·D4): 경로는 `cwd` 기준 절대 경로. Edit·MultiEdit·Write `tool_start`를 `running`으로 넣고, `tool_end` isError면 빼고 아니면 `ok`. `created`는 그 `toolUseId`가 들어오면 그 Write 경로를 `generated`에(이미 있으면 시각만). Read `file_path`, Grep·Glob `path`(있을 때)는 `read`. `todo_update`는 `todos`. `agent_start`·`agent_end`·`agentId` 있는 `tool_start`·`tool_end`는 `agents`. `turn_result`면 `turnOpen` false이고 아직 running인 agent는 `done`. `history`: 상태를 비우고 `tool_call` 항목으로 수정·읽기를 다시 만들며(결과 항목 `tool_result` isError면 뺌), 그 세션에서 앞서 Read·Edit·Write한 적 없는 경로의 Write는 생성물, 마지막 `update_todos` 호출 입력으로 `todos`(입력 모양이 다르면 건너뜀). 서브에이전트는 만들지 않는다.

- [ ] **Step 1: 실패하는 테스트 작성** — 위 규칙마다 하나씩: 실패한 수정 빼기, 서브에이전트 안 수정도 모으기, MultiEdit diff 줄 수, `created` 순서(먼저 와도 뒤에 와도), `history`로 다시 만들기와 생성물 어림, 모양이 다른 입력 건너뛰기, 턴 끝 정리, 부모 agent 들여쓰기 정보.
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS
- [ ] **Step 5:** Commit `feat: 보조 패널 상태를 하네스 이벤트에서 모으는 리듀서를 더한다`

### Task 10: 보조 패널 틀(탭·폭·접기·다른 곳에서 열기)

**Files:**
- Create: `src/gui/renderer/side/SidePanel.tsx`, `src/gui/renderer/side/layout.ts`
- Modify: `src/gui/renderer/chat/ChatWindow.tsx`, `src/gui/renderer/chat/ToolLine.tsx`, `src/gui/renderer/cards/PlanCard.tsx`, `src/gui/renderer/messages.ts`, `src/gui/renderer/styles.css`
- Test: `test/gui-side-panel.test.tsx`, `test/gui-side-layout.test.ts`

**Interfaces:**
- Consumes: Task 7 `PanelsState`·`SideTab`·`DEFAULT_PANELS`, Task 9 상태
- Produces:
  - `layout.ts`: `SIDE_MIN_WIDTH = 280`, `CHAT_MIN_WIDTH = 480`, `clampSideWidth(width: number, windowWidth: number): number`(최대 창 폭의 45%), `sideAutoCollapsed(windowWidth: number, personaWidth: number, sideWidth: number): boolean`(대화 영역 < 480이면 참)
  - `export interface SideOpenRequest { tab: SideTab; path?: string; toolUseId?: string; agentId?: string }`
  - `SidePanel` props: `{ state: SidePanelState; panels: PanelsState; autoCollapsed: boolean; request?: SideOpenRequest; onPanels(next: PanelsState, save: boolean): void; children by tab }` — 탭 내용 컴포넌트는 Task 11~13이 채우고, 이 task에서는 각 탭이 "아직 없어요"를 보이는 자리만.
  - 계획 탭은 `state.plan`이 있을 때만 탭 줄에 있다.
  - `ToolRow`에 Edit·MultiEdit·Write면 "diff 보기" 버튼(`onOpenSide({ tab: "diff", path, toolUseId })`), `PlanCard`에 "전체 보기"(`{ tab: "plan" }`). `ChatWindow`가 `SideOpenRequest`를 받아 접혀 있으면 펼치고(`sideCollapsed: false` 저장) 그 탭으로.
  - ⌥⌘B·메뉴 `toggleSidePanel` → `sideCollapsed` 뒤집기(저장). 자동 접힘은 저장하지 않는다.
  - `ChatWindow`의 `chatReducer`와 별도로 `useReducer(reduceSide)`를 두고, `session:event`·`tool:created`·`conversation:reset`·계획 카드 요청을 같이 넘긴다.

- [ ] **Step 1: 실패하는 테스트 작성** — `clampSideWidth`·`sideAutoCollapsed` 경계값, 탭 전환과 `sideTab` 저장, 계획 탭 보이기, "아직 없어요", 다른 곳에서 열기 네 경로(상태 줄 비용은 Task 13에서 단언), 접힌 상태에서 열면 펼침, 자동 접힘이 `setPanels`를 부르지 않음, ⌥⌘B.
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현. 탭 머리는 글자 탭 + 선택 탭 밑줄(`--c-accent` 계열 기존 변수), 경계 끌기는 `PersonaPanel`의 끌기 방식과 같게.
- [ ] **Step 4:** PASS, `npm test`·`npm run typecheck`
- [ ] **Step 5:** Commit `feat: 대화 창에 보조 패널 틀과 탭 열기 경로를 더한다`

### Task 11: diff·파일·생성물·작업·계획 탭

**Files:**
- Create: `src/gui/renderer/side/DiffTab.tsx`, `FilesTab.tsx`, `FileViewer.tsx`, `GeneratedTab.tsx`, `WorkTab.tsx`, `PlanTab.tsx`
- Modify: `src/gui/renderer/side/SidePanel.tsx`, `messages.ts`, `styles.css`
- Test: `test/gui-side-tabs.test.tsx`

**Interfaces:**
- Consumes: Task 9 도우미, Task 7 `AppApi` 파일 메서드, `DiffView`, `Markdown`, `ToolLine`의 줄 모양
- Produces: 각 탭 컴포넌트(`{ state, api, request? }`)
- 규칙(spec 5.2~5.6): diff 넘기기 "1/3 · 오후 2:14"(시각은 `toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })`), 처음은 최근 수정, `request.toolUseId`가 있으면 그 수정. 파일 탭 폴더는 펼칠 때 `listDir`, 읽음·고침 점과 상위 폴더 점, "이 세션에서 본 파일만" 토글(모은 경로로 트리), 2,000개 넘으면 "N개 더 있어요". `FileViewer`: 텍스트는 기존 하이라이트, 이미지 미리보기, `hidden`이면 "여기서는 보이지 않아요" + "기본 앱으로 열기", 머리에 "기본 앱으로 열기"·"Finder에서 보기", 실패하면 알림. 생성물 탭은 열 때 `pathsExist`, 없으면 흐리게 "지금은 없어요". 작업 탭: "4개 중 2개 완료", ○◐●, 서브에이전트 들여쓰기·경과 시간(1초 갱신)·펼치면 도구 줄, 진행 중 펼침·끝나면 접힘(사용자가 바꾼 건 유지), `request.agentId`면 그 줄 펼치고 스크롤. 계획 탭: 마크다운.

- [ ] **Step 1: 실패하는 테스트 작성** — 탭마다 핵심 규칙 하나 이상(위 목록), 가짜 `api`.
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS
- [ ] **Step 5:** Commit `feat: 보조 패널의 diff·파일·생성물·작업·계획 탭을 그린다`

### Task 12: 요약 탭

**Files:**
- Create: `src/gui/renderer/side/SummaryTab.tsx`
- Modify: `SidePanel.tsx`, `messages.ts`, `styles.css`
- Test: `test/gui-side-summary.test.tsx`

**Interfaces:**
- Consumes: Task 7 `summaryBlocks`·`mergeSummaryBlocks`, Task 9 도우미, Task 13의 `CostBrief`(prop으로 받음, 없으면 비용 블록은 "아직 없어요")
- 규칙(spec 5.1): 블록 내용(diff 파일 수와 최근 3개·+/−, 작업 진행 중 할 일과 일하는 서브에이전트, 비용 두 줄, 생성물 개수와 최근 3개, 파일 본 수, 계획 첫 3줄), 제목 줄 접기·"크게 보기", 제목 줄 끌어 순서 바꾸기(HTML 드래그 앤 드롭), 키보드 ⌥↑·⌥↓, 바뀌면 `onPanels(…, true)`, 빈 블록은 "아직 없어요"와 낮은 높이.

- [ ] **Step 1: 실패하는 테스트 작성** — 접기 저장, ⌥↓로 순서 바꿈 저장, 끌어 놓기(dragstart/drop 이벤트) 저장, "크게 보기"가 그 탭을 엶, 빈 블록.
- [ ] **Step 2–4:** FAIL → 구현 → PASS
- [ ] **Step 5:** Commit `feat: 보조 패널 요약 탭 블록과 순서 기억을 더한다`

### Task 13: 비용 탭과 상태 줄

**Files:**
- Create: `src/gui/renderer/side/CostTab.tsx`, `src/gui/renderer/side/StartingCreditSheet.tsx`
- Modify: `src/gui/renderer/chat/StatusBar.tsx`, `ChatWindow.tsx`, `SidePanel.tsx`, `messages.ts`, `styles.css`
- Test: `test/gui-side-cost.test.tsx`, `test/gui-panel-status.test.tsx`

**Interfaces:**
- Consumes: Task 7 `costDetail`·`setStartingCredit`·`cost:summary`, Task 6 `CostDetail`·`CostRow`
- Produces: `formatApproxUsd(usd: number): string` → `"≈ $0.42"`(`StatusBar.tsx`에서 export)
- 규칙(spec 6.6):
  - 상태 줄: `≈ $0.42 ▸`(`cost:summary.sessionUsd`, 받기 전에는 `≈ $0.00`), `title` "오늘 ≈ $3.10 · 잔액 ≈ $81.20", 누르면 `{ tab: "cost" }`.
  - 비용 탭: 탭을 열 때와 `turn_result`를 받을 때 `costDetail()`. 세 줄, 흐린 줄 "확정 금액 맞추기는 다음 단계에서 설정과 함께 열려요", 잔액 "≈ $81.20 남음 (시작 $100, 12월 1일부터)"(`startedOn` 없으면 "시작 날짜 모름"), `readFailed`면 위에 "기록을 읽지 못했어요 — 이 세션 합계만 보여요".
  - 턴 목록: 시각·모델(여럿이면 "모델 N개", 펼치면 모델별)·보낸·받은 토큰(`formatTokenCount`와 같은 모양으로 화면 쪽에 따로 둔 함수)·금액, "인격 호출 N건 ≈ $" 펼치면 종류별(종류 이름 문구: 대상 판단·행동 반응·기억 기록·단계 서술·성장 초안·컨디션 시트·인격 만들기 생성). 어림 줄 `title` 문구 세 가지는 spec 6.6 그대로.
  - 시작 잔액 시트: 금액 입력, "오늘부터 다시 셉니다", 0 미만·숫자 아님은 저장 버튼 비활성과 안내, 저장 실패면 시트 안에 이유.

- [ ] **Step 1: 실패하는 테스트 작성** — 상태 줄 `≈`·툴팁·누르면 비용 탭, 세 줄·안내 줄, 시작 날짜 모름, 어림 툴팁 세 문구, 인격 호출 묶음 펼치기, 시트 검증·실패 유지, `readFailed` 문구.
- [ ] **Step 2–4:** FAIL → 구현 → PASS
- [ ] **Step 5:** Commit `feat: 비용 탭과 상태 줄 추정 금액을 그린다`

### Task 14: SD 작업장과 서브에이전트 배지

**Files:**
- Create: `src/gui/renderer/side/workshop.ts`, `src/gui/renderer/persona/SdCharacter.tsx`, `src/gui/renderer/persona/Workshop.tsx`
- Modify: `src/gui/renderer/chat/PersonaPanel.tsx`, `ChatWindow.tsx`, `messages.ts`, `styles.css`
- Test: `test/gui-workshop.test.ts`, `test/gui-workshop.test.tsx`

**Interfaces:**
- Consumes: Task 9 `AgentView`
- Produces:
  - `SD_SHAPES = 4`, `export interface WorkerView { agentId: string; shape: number; number?: number; label: string; mood: "working" | "done" | "failed" }`
  - `workshopView(agents: AgentView[], order: string[]): WorkerView[]` — `order`는 처음 본 순서로 쌓은 agentId 목록(작업장 컴포넌트가 들고 있음). 모양은 `index % 4`, 번호는 `Math.floor(index / 4) + 1`이 2 이상일 때. `label`은 description 앞 16자(코드 포인트).
  - `Workshop`: 진행 중인 서브에이전트가 하나라도 있거나 사라지는 중인 캐릭터가 있으면 보인다. 끝난 캐릭터는 2,000ms 뒤 사라진다. 누르면 `onOpenSide({ tab: "work", agentId })`. 넘치면 가로 스크롤과 끝에 개수.
  - `SdCharacter`: `{ shape, number?, label, mood }`, CSS 클래스 `sd-shape-<n>`·`sd-<mood>`, 흔들림 1.2s 주기(`@media (prefers-reduced-motion: reduce)`에서 끔).
  - 접힌 초상화에 배지 "서브에이전트 N명 일하는 중"(진행 중 수), 누르면 작업 탭. 패널이 접힌 동안 작업장 띠는 그리지 않는다.

- [ ] **Step 1: 실패하는 테스트 작성** — 모양 순환·번호, 16자 자르기, 끝남·실패 표정, 2초 뒤 사라짐(fake timers), 턴 끝(`turn_result`)에 남은 캐릭터 정리(Task 9 리듀서가 done으로 바꿈 → 2초 뒤 사라짐), 누르면 작업 탭 요청, 배지 수.
- [ ] **Step 2–4:** FAIL → 구현 → PASS
- [ ] **Step 5:** Commit `feat: 서브에이전트를 SD 캐릭터로 보이는 작업장과 배지를 더한다`

### Task 15: 떠 있는 초상화 끌기와 자석

**Files:**
- Create: `src/gui/renderer/persona/portraitSnap.ts`, `src/gui/renderer/persona/FloatingPortrait.tsx`
- Modify: `src/gui/renderer/chat/PersonaPanel.tsx`(접힌 모양을 `FloatingPortrait`로 옮김), `ChatWindow.tsx`, `messages.ts`, `styles.css`
- Test: `test/gui-portraitSnap.test.ts`, `test/gui-floatingPortrait.test.tsx`

**Interfaces:**
- Consumes: Task 7 `PanelsState.portrait`
- Produces (`portraitSnap.ts`, 좌표는 영역 안 px, 초상화 왼쪽 위 기준):
  - `export interface Area { width: number; height: number; inputTop: number }`, `export interface Size { width: number; height: number }`
  - `SNAP_DISTANCE = 24`, `SNAP_MS = 150`
  - `snapPoints(area: Area, size: Size): { x: number; y: number }[]` — 네 귀퉁이, 네 가장자리 가운데, 입력창 바로 위 왼쪽·오른쪽(`y = inputTop - size.height`), 왼쪽 위(패널 자리, 귀퉁이와 겹치면 하나로). 모두 영역 안으로 자름.
  - `nearestSnap(pos, area, size): { x: number; y: number } | undefined` — 초상화 중심과 자리 중심 거리가 24 이하인 가장 가까운 자리.
  - `dragPosition(raw, area, size, free: boolean): { pos; snap? }` — `free`(⌥)면 끌림 없음, 아니면 가까운 자리가 있으면 그 자리로 당긴 위치와 표시할 `snap`.
  - `clampInto(pos, area, size)`, `toRatio(pos, area, size): { x; y }`(0~1, 이동 가능 범위 기준), `fromRatio(ratio, area, size)`
- `FloatingPortrait`: 포인터 끌기(`pointerdown`/`move`/`up`, 창 밖으로 못 나감), 놓으면 붙는 자리면 `SNAP_MS` 미끄러짐(CSS transition, reduced-motion이면 없음), 위치는 놓을 때 `toRatio`로 저장, 창 크기가 바뀌면 `fromRatio`로 다시 놓고 `clampInto`. 한 번 누르기 = 말풍선 토글, 두 번 = 패널 펼치기. 키보드: 화살표 16px, ⇧+화살표는 그 방향의 다음 붙는 자리, Enter 펼치기. 끄는 중 붙을 자리에 헤어라인 표시(`data-testid="snap-hint"`).

- [ ] **Step 1: 실패하는 테스트 작성** — `snapPoints` 개수와 영역 안, 24px 경계(24 당김·25 안 당김), ⌥ 무시, `clampInto`(영역을 줄였을 때), 비율 왕복, 컴포넌트: 화살표 이동 저장, ⇧→ 다음 자리, Enter 펼침, 두 번 누르기, 끌기 중 힌트.
- [ ] **Step 2–4:** FAIL → 구현 → PASS
- [ ] **Step 5:** Commit `feat: 떠 있는 초상화를 끌어 옮기고 붙는 자리에 끌려가게 한다`

### Task 16: probe와 문서

**Files:**
- Modify: `docs/suberpowers/notes/probe-results.md`, `CLAUDE.md`, `README.md`, `docs/roadmap.md`, 이 plan의 체크박스
- (버릴 스크립트는 scratchpad에)

- [ ] **Step 1: probe** — spec 13절: 가짜가 아닌 SDK 실행기의 이벤트 순서를 확인하는 버릴 스크립트로, 실제 API 호출 없이 확인할 수 없으면 기존 `src/runner/claudeSdk/events.ts`의 매핑(assistant 메시지 → `tool_start`, user 메시지의 도구 결과 → `tool_end`)과 SDK가 assistant 메시지를 낸 뒤 도구를 실행한다는 문서 근거를 적는다. 실제 실행 확인은 사용자 확인 목록에 "새 파일을 만든 Write가 생성물 탭에 보이는지"로 남긴다. 결과를 `probe-results.md`에 적는다.
- [ ] **Step 2: 사용자 확인 목록** — `probe-results.md`에 "spec 3b-1 사용자 확인": 보조 패널 끌기·⌥⌘B·자동 접힘, 탭 네 경로, 파일 트리와 Finder·기본 앱 열기, 생성물, 비용 탭 합계가 턴마다 느는지, 시작 잔액 바꾸기, SD 작업장 흔들림·사라짐, 초상화 끌기와 자석 느낌·⌥, 창 크기 바꾼 뒤 초상화 위치, 다크 모드에서 색.
- [ ] **Step 3: 문서** — CLAUDE.md 구조 표(`src/usageLog.ts`, `src/app/recordingModelClient.ts`, `src/gui/main/fileAccess.ts`·`costSummary.ts`, `src/gui/renderer/side/`·`persona/`, `pricing.ts` 설명 갱신, `usageStore.ts`의 `startedOn`, `turn_result.usageByModel`, `AppServices.modelClientFor`·`recordCall`, `onCost` 언급 제거), README(비용 기록 파일 위치), `docs/roadmap.md`(3b-1 구현 완료, 다음 3b-2).
- [ ] **Step 4:** `npm test`·`npm run typecheck` PASS
- [ ] **Step 5:** Commit `docs: spec 3b-1 구현을 구조 표·README·로드맵·사용자 확인 목록에 반영한다`
