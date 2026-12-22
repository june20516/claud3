# 관리 창 뼈대와 설정 (spec 3c-1) Implementation Plan

> **agentic worker에게:** REQUIRED SUB-SKILL: 이 plan을 task 단위로 구현하려면 suberpower:subagent-driven-development 또는 suberpower:executing-plans를 사용하세요. Step은 추적을 위해 checkbox(`- [ ]`) 문법을 사용합니다.

**Goal:** ⌘,로 여는 관리 창과 설정 네 화면(연동과 키·일반·비용·단축키)을 만들고, 비용 확정 동기화·가격표 편집·UI 언어(한국어/English)·단축키 바꾸기를 동작하게 한다.

**Architecture:** 코어는 순수 모듈(`shortcuts.ts`·`resolvePriceTable`·확정+추정 합치기)과 I/O 모듈(`auth.ts` 키체인, `userConfig.ts`, `costSync.ts`)로 나눈다. GUI main의 관리 창 로직은 Electron을 모르는 `manageHost.ts`에 두고 `index.ts`·`windows.ts`는 연결만 한다. 화면은 `renderer/manage/`에 새로 두고, 문구는 `messages.ts`의 `ko`·`en` 사전, 색은 `--c-*` 변수만 쓴다.

**Tech Stack:** TypeScript, Electron, React 19, electron-vite, vitest(jsdom), Claude Agent SDK, macOS `security`.

**Spec:** `docs/suberpowers/specs/2026-12-22-gui-manage-settings-design.md` (D1~D23을 결정 번호로 인용한다. 실행자는 spec과 이 plan을 함께 읽는다)

## Global Constraints

- 모든 사용자 문구는 한국어(영어 사전 `en` 제외). GUI 문구는 `src/gui/renderer/messages.ts` 키로만, 메뉴 문구는 `src/gui/main/menuLabels.ts`로만. 문구는 짧은 라벨·상태·명사형("~해요" 설명체 금지). 영어는 Sentence case.
- 색은 `theme/yuzu.css`의 `--c-*` 변수만. `styles.css`·인라인 style에 색 리터럴 금지(`test/gui/renderer/styleColors.test.ts`).
- 화면(`src/gui/renderer/**`)은 `node:`·`electron`·SDK를 import하지 않고, 다른 `src` 모듈은 `import type`이거나 순수 모듈 목록(`src/gui/shared/**` 포함)만(`test/gui-boundary.test.ts`).
- main에서 Electron을 아는 파일은 `index.ts`·`windows.ts`뿐이다. 새 main 모듈은 Electron을 모른다.
- API 키·Admin 키 값을 화면·파일·로그·오류 문구·경고·테스트 스냅숏에 남기지 않는다. 키체인에 쓸 때 값은 `security` 명령 인자가 아니라 stdin으로(D2).
- 키체인 서비스: API `anthropic-api`(기존), Admin `anthropic-admin-api`(D3).
- 비용 API: `GET https://api.anthropic.com/v1/organizations/analytics/cost`, 헤더 `x-api-key`·`anthropic-version: 2026-10-21`·`anthropic-beta: analytics-usage-cost-2026-08-24`, `time_bucket_width=1h`, `api_key_ids[]`, 한 요청 31일 이하, 범위 시작은 2026-01-01 이후·최근 365일 이내, `cost.amount`(센트 소수 문자열) ÷ 100 = USD.
- 키 목록: `GET https://api.anthropic.com/v1/organizations/api_keys?status=active&limit=1000`, 다음 쪽은 `after_id=<last_id>`(`has_more`). `partial_key_hint` 형식 `sk-ant-api03-R2D...igAA`.
- 연결 확인: API 키 `GET https://api.anthropic.com/v1/models?limit=1`, Admin 키 `GET https://api.anthropic.com/v1/organizations/me`(D22).
- 자동 테스트는 실제 API·실제 키체인·실제 Electron을 쓰지 않는다(fetch·명령 실행기·Electron 객체는 주입한 가짜).
- `any` 금지, TDD(실패하는 테스트 먼저).
- 커밋 끝 두 줄: `Co-Authored-By: <실제 작업 모델> <noreply@anthropic.com>`, `Claude-Session: https://claude.ai/code/session_01KrC1eUZub3BS4szunhHKWX`.

## Review Focus

1. 키 값에 `"`·`\`·공백·줄바꿈이 섞인 붙여넣기(앞뒤 공백 포함): 앞뒤 공백은 잘라 저장하고, 줄바꿈이 남으면 거절하며, 따옴표·역슬래시는 `security -i` 문법대로 감싸 그대로 저장된다 — Task 2.
2. 로컬 시간대가 UTC와 다를 때 자정 근처의 시간 묶음: "오늘"·"이번 달"은 로컬 날짜 기준으로 묶음을 나누고 경계 묶음이 두 날에 두 번 세지지 않는다 — Task 8.
3. 비용 API 응답이 비었거나(`data: []`) 일부 묶음에 행이 없음: 0으로 보고 앞의 확정 값을 그 구간만 덮어쓴다(빈 응답이 "실패"가 아님) — Task 7.
4. 단축키 기록 중 IME 조합 키(`isComposing`, `Process`)나 수정키만 누름: 무시하고 계속 기다린다(거절 문구도 내지 않음) — Task 5·13.
5. 가격표 칸에 `1e3`·`" 2 "`·`-0`·빈 글 입력: 공백은 자르고, `-0`은 0, 빈 글은 저장하지 않고 원래 값으로 돌아가며, `1e3`(=1000)은 허용 — Task 13.

---

## File Structure

| 파일 | 책임 |
|---|---|
| `src/userConfig.ts` (수정) | 새 키 `uiLanguage`·`prices`·`shortcuts`·`keys`·`costSync` 검증과 읽기 |
| `src/usageStore.ts` (수정) | `startedAt` 저장·읽기 |
| `src/auth.ts` (수정) | 키 종류별 읽기·쓰기(stdin)·지우기 |
| `src/harness/pricing.ts` (수정) | `resolvePriceTable` |
| `src/usageLog.ts` (수정) | `UsageCall.modelUsd` |
| `src/runner/claudeSdk/runner.ts`·`factory.ts` (수정) | 연결마다 env 만들기 |
| `src/harness/model/anthropic.ts` (수정) | 키를 부를 때마다 읽기 |
| `src/app/services.ts` (수정) | `apiKey()`·`userConfig()`·`priceTable()` 함수화 |
| `src/gui/shared/shortcuts.ts` (새) | 단축키 표·파싱·표시·겹침 (순수) |
| `src/gui/shared/ipc.ts` (수정) | 관리 창 IPC 계약 |
| `src/gui/main/keyCheck.ts` (새) | 연결 확인 호출 |
| `src/gui/main/costSync.ts` (새) | 키 id 찾기·비용 API 동기화·`confirmed.json` |
| `src/gui/main/confirmedCost.ts` (새) | 확정+추정 합치기 (순수) |
| `src/gui/main/costSummary.ts` (수정) | 확정 반영·모델 금액 |
| `src/gui/main/menuLabels.ts` (새) | 메뉴 문구 ko·en |
| `src/gui/main/menu.ts` (수정) | 단축키 표·언어로 메뉴 만들기, "관리…" |
| `src/gui/main/manageHost.ts` (새) | 관리 창 IPC 처리(상태·키·설정·가격·단축키·동기화), Electron 모름 |
| `src/gui/main/appState.ts` (수정) | `manage: { section, bounds? }` |
| `src/gui/main/windows.ts`·`index.ts` (수정) | `manage` 창, 연결, 브로드캐스트 |
| `src/gui/renderer/messages.ts` (수정) | `ko`·`en` 사전, `t`의 언어 |
| `src/gui/renderer/manage/*` (새) | 관리 창 화면 |
| `src/gui/renderer/side/CostTab.tsx`·`chat/StatusBar.tsx`·`chat/ChatWindow.tsx`·`start/StartWindow.tsx` (수정) | 확정 표시·⇧Tab 표·키 등록 |

---

### Task 1: 앱 설정 새 키와 시작 시각

**Files:**
- Modify: `src/userConfig.ts`, `src/usageStore.ts`
- Test: `test/userConfig.test.ts`, `test/usageStore.test.ts`

**Interfaces:**
- Produces:
  - `type UiLanguage = "system" | "ko" | "en"` (export, `src/userConfig.ts`)
  - `UserConfig`에 `uiLanguage?: UiLanguage; prices?: Record<string, ModelPrice>; shortcuts?: Record<string, string>; keys?: { api?: { changedOn: string }; admin?: { changedOn: string } }; costSync?: { apiKeyId?: string }`
  - `UsageSnapshot.startedAt?: string`(ISO), `resetStartingCredit(usd, today, dir, now?: Date)`가 `startedAt`도 씀

- [ ] **Step 1: 실패하는 테스트**

`test/userConfig.test.ts`에 더한다:
```ts
it("새 키를 읽고 틀린 값은 그 값만 경고하고 버린다", async () => {
  await writeConfig({
    uiLanguage: "en",
    prices: { "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, bad: { input: -1, output: 1, cacheRead: 1, cacheWrite: 1 } },
    shortcuts: { find: "CmdOrCtrl+G", focusInput: "", nope: 3 },
    keys: { api: { changedOn: "2026-12-03" }, admin: { changedOn: "어제" } },
    costSync: { apiKeyId: "apikey_01" },
  });
  const { config, warnings } = await readUserConfig(dir);
  expect(config.uiLanguage).toBe("en");
  expect(Object.keys(config.prices ?? {})).toEqual(["claude-opus-5-5"]);
  expect(config.shortcuts).toEqual({ find: "CmdOrCtrl+G", focusInput: "" });
  expect(config.keys).toEqual({ api: { changedOn: "2026-12-03" } });
  expect(config.costSync).toEqual({ apiKeyId: "apikey_01" });
  expect(warnings).toHaveLength(3); // prices.bad, shortcuts.nope, keys.admin
});
it("uiLanguage가 목록 밖이면 경고하고 키를 넣지 않는다", ...); // "fr" → undefined, 경고 1
```
`test/usageStore.test.ts`: `resetStartingCredit(50, "2026-12-22", dir, new Date("2026-12-22T05:30:00Z"))` 뒤 읽은 값의 `startedAt === "2026-12-22T05:30:00.000Z"`; `startedAt`이 ISO가 아닌 파일은 그 키만 버림.

- [ ] **Step 2: 실행해 실패 확인**

Run: `npx vitest run test/userConfig.test.ts test/usageStore.test.ts`
Expected: FAIL (새 키가 읽히지 않음)

- [ ] **Step 3: 구현**

`shortcuts`의 키 검증은 "문자열 값"까지만(동작 id가 표에 있는지는 Task 5의 `effectiveShortcuts`가 거른다. `userConfig.ts`는 GUI 모듈을 import하지 않는다). `prices` 항목은 네 칸 모두 0 이상 1000 이하 유한수. 경고 문구는 기존 형식(키 이름과 값)을 따른다.

- [ ] **Step 4: 통과 확인** — 같은 명령, PASS
- [ ] **Step 5: Commit** — `feat: 앱 설정에 언어·가격표·단축키·키 날짜·동기화 키 id를 더한다`

---

### Task 2: 키체인 읽기·쓰기·지우기

**Files:**
- Modify: `src/auth.ts`
- Test: `test/auth.test.ts`

**Interfaces:**
- Produces:
  - `type KeyKind = "api" | "admin"`
  - `type CommandRunner = (command: string, args: string[], stdin?: string) => Promise<{ exitCode: number; stdout: string }>`(기존 타입에 `stdin?` 추가)
  - `readKey(kind: KeyKind, run?): Promise<string | undefined>`; `readApiKey(run?)`는 그대로(없으면 `MissingApiKeyError`)
  - `writeKey(kind: KeyKind, value: string, run?): Promise<void>`(실패면 `KeychainError`(종료 코드만 담음) 던짐)
  - `deleteKey(kind: KeyKind, run?): Promise<void>`(없는 항목(종료 코드 44)은 성공)
  - `normalizeKeyInput(raw: string): string | undefined`(앞뒤 공백 자름, 빈 글·줄바꿈 포함·2000자 초과면 undefined)

- [ ] **Step 1: 실패하는 테스트**

```ts
it("writeKey는 값을 stdin으로만 넘긴다", async () => {
  const calls: { command: string; args: string[]; stdin?: string }[] = [];
  await writeKey("admin", 'sk-ant-admin01-a"b\\c', async (command, args, stdin) => { calls.push({ command, args, stdin }); return { exitCode: 0, stdout: "" }; });
  expect(calls[0].command).toBe("security");
  expect(calls[0].args).toEqual(["-i"]);
  expect(calls[0].args.join(" ")).not.toContain("sk-ant");
  expect(calls[0].stdin).toContain("-s anthropic-admin-api");
  expect(calls[0].stdin).toContain('"sk-ant-admin01-a\\"b\\\\c"');
  expect(calls[0].stdin).toMatch(/add-generic-password -U -a .+ -s anthropic-admin-api -w /);
});
it("writeKey 실패 오류에 키 값이 없다", ...);   // exitCode 1 → KeychainError, message에 값 없음
it("deleteKey는 항목이 없어도(44) 성공", ...);
it("readKey('admin')은 없으면 undefined", ...); // find-generic-password -s anthropic-admin-api -w
it("normalizeKeyInput", () => {
  expect(normalizeKeyInput("  sk-ant-x \n")).toBe("sk-ant-x");
  expect(normalizeKeyInput("a\nb")).toBeUndefined();
  expect(normalizeKeyInput("   ")).toBeUndefined();
});
```

- [ ] **Step 2: 실패 확인** — `npx vitest run test/auth.test.ts`, FAIL
- [ ] **Step 3: 구현** — stdin 한 줄 형식: `add-generic-password -U -a <os 사용자 이름> -s <서비스> -w "<값의 \\와 \" 이스케이프>"\n`. 기본 실행기는 `execFile`에 `input` 대신 `child.stdin.end(stdin)`.
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: Commit** — `feat: 키체인에 키를 stdin으로 쓰고 지우는 함수를 더한다`

---

### Task 3: 가격표 설정과 모델별 금액 기록

**Files:**
- Modify: `src/harness/pricing.ts`, `src/usageLog.ts`, `src/harness/session.ts`, `src/app/conversation.ts`, `src/app/recordingModelClient.ts`, `src/harness/model/anthropic.ts`, `src/persona/create.ts`, `src/app/personaCreator.ts`, `src/gui/main/costSummary.ts`
- Test: `test/harness-pricing.test.ts`, `test/usageLog.test.ts`, `test/gui-costSummary.test.ts`, 각 호출처의 기존 테스트에 한 개씩

**Interfaces:**
- Produces:
  - `resolvePriceTable(overrides?: Record<string, ModelPrice>): PriceTable` (기본 표 복사 위에 덮음, 원본 불변)
  - `UsageCall.modelUsd?: Record<string, number>`; `estimateModelUsageCostByModel(usage: UsageByModel, table): { usd: number; approx?: CostApprox; byModel: Record<string, number> }`(웹 검색 금액은 그 모델 몫에 포함)
  - `HarnessSessionDeps.priceTable?: () => PriceTable`; `createAnthropicModelClient({ apiKey, createMessage?, priceTable?: () => PriceTable })`; `RecordingContext.priceTable?: () => PriceTable`; `PersonaCreateDeps.priceTable?: () => PriceTable`; `CostReaderParams.priceTable?: () => PriceTable`. 모두 없으면 `DEFAULT_PRICE_TABLE`.
  - `openConversation`의 턴 기록은 `services.priceTable()`(Task 4가 만듦, 이 task에서는 `options.priceTable ?? (() => DEFAULT_PRICE_TABLE)`로 받음)

- [ ] **Step 1: 실패하는 테스트**

```ts
it("resolvePriceTable은 덮은 모델만 바꾸고 새 모델을 더한다", () => {
  const t = resolvePriceTable({ "claude-sonnet-5-5": { input: 2.4, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, "my-model": { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } });
  expect(t["claude-sonnet-5-5"].input).toBe(2.4);
  expect(t["claude-opus-5-5"]).toEqual(DEFAULT_PRICE_TABLE["claude-opus-5-5"]);
  expect(t["my-model"].output).toBe(2);
  expect(DEFAULT_PRICE_TABLE["claude-sonnet-5-5"].input).toBe(2);
});
it("턴 기록은 바꾼 가격표로 금액과 modelUsd를 적는다", ...); // conversation: priceTable이 sonnet input 4 → usd 반영, modelUsd 합 = usd
it("parseUsageLines는 modelUsd의 숫자가 아닌 값이 있으면 그 키만 버린다", ...);
it("비용 탭 모델 금액은 modelUsd가 있으면 그 값, 없으면 지금 가격표로 어림", ...); // costSummary
```

- [ ] **Step 2: 실패 확인** — `npx vitest run test/harness-pricing.test.ts test/usageLog.test.ts test/gui-costSummary.test.ts`
- [ ] **Step 3: 구현** — 각 호출처는 부를 때마다 `priceTable()`을 읽는다(설정이 바뀌면 다음 계산부터 적용).
- [ ] **Step 4: 통과 확인** — 위 명령과 `npm test` 전체 PASS
- [ ] **Step 5: Commit** — `feat: 가격표를 설정으로 받고 비용 기록에 모델별 금액을 적는다`

---

### Task 4: 공용 기능이 키·설정을 그때그때 읽는다 (D4·D21)

**Files:**
- Modify: `src/runner/claudeSdk/runner.ts`, `src/runner/claudeSdk/factory.ts`, `src/harness/model/anthropic.ts`, `src/app/services.ts`, `src/app/conversation.ts`, `src/gui/main/startup.ts`, `src/main.ts`, `src/gui/main/index.ts`(create 부분만)
- Test: `test/runner-claudeSdk*.test.ts`(기존 runner 테스트 파일), `test/app-services.test.ts`(없으면 새로), `test/gui-startup.test.ts`, `test/harness-model-anthropic.test.ts`(기존 이름에 맞춤)

**Interfaces:**
- Consumes: Task 3의 `resolvePriceTable`
- Produces:
  - `createClaudeSdkRunner({ queryFn, baseOptions, env?: () => Promise<Record<string, string | undefined>> })`: 연결(처음·재연결·`replace`가 여는 새 연결)마다 `env`가 있으면 불러 `options.env`로 쓴다
  - `createChatSdkRunner({ apiKey: () => Promise<string>, ... })`·`createResearchSdkRunner` 같음
  - `createAnthropicModelClient({ apiKey: () => Promise<string>, ... })`: 키가 바뀌면(이전과 다른 값) 클라이언트를 새로 만든다
  - `AppServicesOptions.apiKey: () => Promise<string>`; `AppServicesOptions.userConfig: () => UserConfig`(+ `reloadUserConfig(): Promise<void>`는 `AppServices`에); `AppServices.priceTable(): PriceTable`(= `resolvePriceTable(userConfig().prices)`); `AppServices.keys: { api(): Promise<string>; invalidate(kind: KeyKind): void }`
  - `resolveConfig(cwd)`는 부를 때마다 `userConfig().rulebookNames`를 읽는다
  - `startup.ts`의 `create(apiKey, config)`는 `create(keys, config)`로

- [ ] **Step 1: 실패하는 테스트**

```ts
it("재연결 때 env를 다시 불러 새 키를 쓴다", async () => {
  let key = "k1"; const seen: (string | undefined)[] = [];
  const runner = createClaudeSdkRunner({ queryFn: fakeQuery((opts) => seen.push(opts.env?.ANTHROPIC_API_KEY)), baseOptions: {}, env: async () => ({ ANTHROPIC_API_KEY: key }) });
  // 연결 → key = "k2" → 끊김으로 재연결
  expect(seen).toEqual(["k1", "k2"]);
});
it("모델 클라이언트는 키가 바뀌면 새 클라이언트로 부른다", ...);
it("services.resolveConfig는 설정을 다시 읽은 뒤의 rulebookNames를 쓴다", ...);
it("services.priceTable은 reloadUserConfig 뒤 새 단가", ...);
it("keys.invalidate('api') 뒤 api()는 키체인을 다시 읽는다, 그 전에는 한 번만 읽는다", ...);
```

- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현** — 키 캐시는 `services` 안 `Map<KeyKind, Promise<string>>`. 터미널(`main.ts`)은 `readApiKey`를 그대로 쓰되 함수로 감싸 넘긴다.
- [ ] **Step 4: 통과 확인** — `npm test`, `npm run typecheck` PASS
- [ ] **Step 5: Commit** — `refactor: 공용 기능이 API 키·앱 설정·가격표를 부를 때마다 읽게 한다`

---

### Task 5: 단축키 표 (순수)

**Files:**
- Create: `src/gui/shared/shortcuts.ts`
- Test: `test/gui-shortcuts.test.ts`

**Interfaces:**
- Produces:
  - `type ShortcutAction = "newConversation" | "newWindow" | "openProject" | "openSessions" | "openManage" | "closeWindow" | "quit" | "togglePersonaPanel" | "toggleSidePanel" | "find" | "focusInput" | "interrupt" | "zoomIn" | "zoomOut" | "zoomReset" | "cyclePermissionMode"`
  - `SHORTCUT_ACTIONS: readonly { action: ShortcutAction; defaultKey: string; fixed: boolean; handledBy: "menu" | "renderer" }[]`(spec 6.6의 기본 키. `closeWindow`·`quit`·`interrupt`는 `fixed: true`. `interrupt`·`cyclePermissionMode`는 `renderer`). 기본 키 글: `CmdOrCtrl+N`, `Shift+CmdOrCtrl+N`, `CmdOrCtrl+O`, `CmdOrCtrl+K`, `CmdOrCtrl+,`, `CmdOrCtrl+W`, `CmdOrCtrl+Q`, `CmdOrCtrl+B`, `Alt+CmdOrCtrl+B`, `CmdOrCtrl+F`, `CmdOrCtrl+L`, `Escape`, `CmdOrCtrl+Plus`, `CmdOrCtrl+-`, `CmdOrCtrl+0`, `Shift+Tab`
  - `RESERVED_KEYS`: 고정 동작 키 + `CmdOrCtrl+C`·`CmdOrCtrl+V`·`CmdOrCtrl+X`·`CmdOrCtrl+A`·`CmdOrCtrl+Z`·`Shift+CmdOrCtrl+Z`
  - `type KeyEventLike = { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean }`
  - `parseAccelerator(e: KeyEventLike): { key: string } | { reject: "reserved" | "needsModifier" } | { ignore: true }`(수정키만·조합 중·`Process`는 ignore. 수정키 순서 `Shift+Alt+CmdOrCtrl+Ctrl+<키>`, 글자는 대문자, `+`는 `Plus`, 키 이름은 `e.code` 기준(`KeyG`→`G`, `Digit1`→`1`, `Comma`→`,`))
  - `formatAccelerator(key: string): string`(`Shift+CmdOrCtrl+N` → `⇧⌘N`, `Alt`→`⌥`, `Ctrl`→`⌃`, `Escape`→`Esc`, `Tab`→`Tab`, `Plus`→`+`, `-`→`−`)
  - `effectiveShortcuts(overrides?: Record<string, string>): Record<ShortcutAction, string>`(모르는 동작 id·고정 동작 덮기는 무시, 빈 글 = 해제)
  - `findConflict(table: Record<ShortcutAction, string>, action: ShortcutAction, key: string): ShortcutAction | undefined`
  - `matchesKey(key: string, e: KeyEventLike): boolean`(화면이 ⇧Tab 같은 renderer 키를 확인)

- [ ] **Step 1: 실패하는 테스트**

```ts
expect(parseAccelerator(ev({ code: "KeyG", key: "g", metaKey: true }))).toEqual({ key: "CmdOrCtrl+G" });
expect(parseAccelerator(ev({ code: "KeyN", key: "N", metaKey: true, shiftKey: true }))).toEqual({ key: "Shift+CmdOrCtrl+N" });
expect(parseAccelerator(ev({ code: "KeyA", key: "A", shiftKey: true }))).toEqual({ reject: "needsModifier" });
expect(parseAccelerator(ev({ code: "Tab", key: "Tab", shiftKey: true }))).toEqual({ key: "Shift+Tab" });
expect(parseAccelerator(ev({ code: "KeyQ", key: "q", metaKey: true }))).toEqual({ reject: "reserved" });
expect(parseAccelerator(ev({ code: "MetaLeft", key: "Meta", metaKey: true }))).toEqual({ ignore: true });
expect(parseAccelerator(ev({ code: "KeyK", key: "Process", metaKey: true, isComposing: true }))).toEqual({ ignore: true });
expect(formatAccelerator("Alt+CmdOrCtrl+B")).toBe("⌥⌘B");
expect(effectiveShortcuts({ find: "CmdOrCtrl+G", quit: "CmdOrCtrl+X", focusInput: "", zzz: "CmdOrCtrl+J" })).toMatchObject({ find: "CmdOrCtrl+G", quit: "CmdOrCtrl+Q", focusInput: "" });
expect(findConflict(effectiveShortcuts(), "find", "CmdOrCtrl+K")).toBe("openSessions");
expect(findConflict(effectiveShortcuts(), "find", "CmdOrCtrl+F")).toBeUndefined();
```

- [ ] **Step 2: 실패 확인** — `npx vitest run test/gui-shortcuts.test.ts`
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 위 명령과 `npx vitest run test/gui-boundary.test.ts`
- [ ] **Step 5: Commit** — `feat: 단축키 표와 파싱·표시·겹침 확인을 더한다`

---

### Task 6: 메뉴 문구 두 벌과 단축키로 만든 메뉴

**Files:**
- Create: `src/gui/main/menuLabels.ts`
- Modify: `src/gui/main/menu.ts`
- Test: `test/gui-menu.test.ts`

**Interfaces:**
- Consumes: Task 5 `ShortcutAction`·`effectiveShortcuts` 결과
- Produces:
  - `MENU_LABELS: { ko: MenuLabels; en: MenuLabels }`(`type MenuLabels = Record<MenuLabelKey, string>`, 지금 menu.ts의 모든 label + "관리…"/"Settings…")
  - `buildMenuTemplate(params)`의 `params`에 `language: "ko" | "en"`·`shortcuts: Record<ShortcutAction, string>`를 더하고, `actions`에 `openManage()`. accelerator는 표에서(빈 글이면 accelerator 없음). "관리…"는 앱 메뉴 "about" 아래 구분선 뒤. 화면 담당 동작(`interrupt`·`cyclePermissionMode`)은 메뉴에 넣지 않는다.

- [ ] **Step 1: 실패하는 테스트**

```ts
it("바꾼 단축키가 메뉴 accelerator가 된다", () => { const t = buildMenuTemplate({ ...base, shortcuts: { ...effectiveShortcuts(), find: "CmdOrCtrl+G" } }); expect(findItem(t, "찾기")?.accelerator).toBe("CmdOrCtrl+G"); });
it("해제한 단축키는 accelerator가 없다", ...);
it("영어면 메뉴 문구가 영어", () => expect(findItem(buildMenuTemplate({ ...base, language: "en" }), "Settings…")).toBeDefined());
it("관리… 는 ⌘, 로 openManage를 부른다", ...);
it("ko와 en 문구 키가 같다", () => expect(Object.keys(MENU_LABELS.en).sort()).toEqual(Object.keys(MENU_LABELS.ko).sort()));
```

- [ ] **Step 2~4:** `npx vitest run test/gui-menu.test.ts` 실패 → 구현 → 통과
- [ ] **Step 5: Commit** — `feat: 메뉴를 단축키 표와 UI 언어로 만들고 관리 메뉴를 더한다`

---

### Task 7: 비용 동기화 (`costSync.ts`)와 연결 확인 (`keyCheck.ts`)

**Files:**
- Create: `src/gui/main/costSync.ts`, `src/gui/main/keyCheck.ts`
- Test: `test/gui-costSync.test.ts`, `test/gui-keyCheck.test.ts`

**Interfaces:**
- Produces:
  - `type FetchLike = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown> }>`
  - `checkKey(kind: KeyKind, key: string, fetch: FetchLike): Promise<"ok" | "unauthorized" | "failed">`(401·403 → unauthorized, 그 밖 비 2xx·예외 → failed)
  - `matchKeyHint(appKey: string, hint: string): boolean`(hint를 `...`로 나눠 앞은 접두어, 뒤는 접미어. `...`가 없으면 false)
  - `type ConfirmedFile = { apiKeyId: string; refreshedAt: string; syncedAt: string; hours: Record<string, number> }`; `readConfirmed(dir): Promise<ConfirmedFile | undefined>`(깨지면 경고 한 번, undefined)
  - `type CostSyncStatus`(spec 4.3 그대로, `src/gui/shared/ipc.ts`에 두고 여기서 import)
  - `type AppKeyChoice = { id: string; name: string; hint: string; createdAt: string }`
  - `createCostSync(deps: { adminKey(): Promise<string | undefined>; appKey(): Promise<string>; fetch: FetchLike; dir: string; now(): Date; startedOn(): Promise<string | undefined>; readKeyId(): string | undefined; writeKeyId(id: string | undefined): Promise<void>; onChange(s: CostSyncStatus): void; onWarning(t: string): void; setTimer?(fn: () => void, ms: number): () => void })` → `{ status(): CostSyncStatus; syncNow(): Promise<CostSyncStatus>; start(): void; stop(): void; listAppKeys(): Promise<AppKeyChoice[]>; keysChanged(): void }`
  - 상수: `SYNC_INTERVAL_MS = 3_600_000`

- [ ] **Step 1: 실패하는 테스트** (가짜 fetch는 URL별 응답 표)

```ts
it("Admin 키가 없으면 fetch를 부르지 않고 disabled", async () => { ... expect(fetch).not.toHaveBeenCalled(); expect(sync.status()).toEqual({ state: "disabled" }); });
it("hint가 하나 맞으면 키 id를 저장하고 그 id로 비용을 부른다", ...); // url에 api_key_ids%5B%5D=apikey_01, writeKeyId("apikey_01")
it("hint가 여럿이거나 없으면 needsKeyChoice이고 비용을 부르지 않는다", ...);
it("범위를 31일씩 나누고 has_more·next_page를 따른다", ...); // startedOn 2026-10-01, now 2026-12-22 → 3구간, 둘째 구간 2쪽
it("센트 문자열을 USD로 바꾸고 USD가 아닌 행은 버리며 한 번 경고", ...); // "41280.000000" → 412.8
it("빈 data는 그 구간 0이고 실패가 아니다", ...);
it("410이면 그 구간을 첫 쪽부터 한 번 다시 받는다, 두 번째 410은 failed", ...);
it("401은 '인증 실패', 5xx는 '연결 실패', 앞의 confirmed.json은 그대로", ...);
it("오류 문구·경고에 Admin 키 값이 없다", ...);
it("키 id가 바뀌면 hours를 비운다, 365일보다 오래된 묶음은 지운다", ...);
it("동시에 두 번 부르면 한 번만 돈다", ...);
it("start는 Admin 키가 있을 때 바로 한 번, 그 뒤 1시간마다", ...); // 가짜 setTimer
it("checkKey: 200 ok, 401 unauthorized, 500 failed, 예외 failed", ...); // keyCheck
```

- [ ] **Step 2: 실패 확인** — `npx vitest run test/gui-costSync.test.ts test/gui-keyCheck.test.ts`
- [ ] **Step 3: 구현** — 범위 시작 = `max(startedOn 로컬 0시 ?? 지난달 1일 로컬 0시, now−365일, 2026-01-01T00:00Z)`를 UTC 정각으로 내림, 끝 = now를 정각으로 올림. `refreshedAt`은 마지막 응답의 `data_refreshed_at`. 쓰기는 임시 파일 → rename(`writeFileAtomic`).
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: Commit** — `feat: Admin 키로 비용 API 확정 금액을 동기화한다`

---

### Task 8: 확정 + 추정 합치기와 비용 읽기 반영

**Files:**
- Create: `src/gui/main/confirmedCost.ts`
- Modify: `src/gui/main/costSummary.ts`, `src/gui/shared/ipc.ts`(`CostBrief`·`CostDetail`)
- Test: `test/gui-confirmedCost.test.ts`, `test/gui-costSummary.test.ts`

**Interfaces:**
- Consumes: Task 7 `ConfirmedFile`·`readConfirmed`, Task 1 `UsageSnapshot.startedAt`
- Produces:
  - `type PeriodCost = { usd: number; confirmedUsd?: number; confirmedUntil?: string; estimatedUsd?: number }`(확정이 없으면 `usd`만)
  - `periodCost(params: { from: Date; to: Date; calls: UsageCall[]; confirmed?: ConfirmedFile }): PeriodCost` — 기준 시각 `cutoff` = `refreshedAt`을 UTC 정각으로 내림. 확정 = 시작 정각이 `[from, to)` 안이고 끝(시작+1h)이 `cutoff` 이하인 묶음. 추정 = `at`이 `[max(from, cutoff), to)` 안인 호출. `from`이 정각이 아니면 그 시간 묶음은 확정에서 빼고 그 시간의 호출을 추정에 넣는다(D23)
  - `CostBrief`: `{ sessionUsd: number; today: PeriodCost; remaining: { usd: number; confirmed: boolean } }`
  - `CostDetail`: `today: PeriodCost; month: PeriodCost; remainingUsd; remainingConfirmed: boolean; confirmedUntil?: string; syncState: "disabled" | "needsKeyChoice" | "ok" | "failed"`(나머지 기존 필드는 유지하되 `todayUsd`·`monthUsd`는 지운다)
  - `createCostReader`에 `readConfirmed?: () => Promise<ConfirmedFile | undefined>`·`syncState?: () => CostDetail["syncState"]`
  - 잔액: `startedAt` → 그 시각부터, 없고 `startedOn`만 → 다음 날 로컬 0시부터 확정+추정, 그 전은 `spentUsd`. 둘 다 없으면 지금 계산(D23)

- [ ] **Step 1: 실패하는 테스트**

```ts
it("기준 시각 앞은 확정, 뒤는 추정", () => {
  const r = periodCost({ from: local("2026-12-22T00:00"), to: local("2026-12-23T00:00"), calls: [call(local("2026-12-22T03:10"), 1), call(local("2026-12-22T10:30"), 2)], confirmed: conf({ refreshedAt: utcOf(local("2026-12-22T09:40")), hours: hoursFrom(local("2026-12-22T00:00"), [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]) }) });
  expect(r.confirmedUsd).toBeCloseTo(4.5); // 0~9시 9묶음, 9시 묶음은 끝이 10시 > cutoff 9시라 제외 → 실제 9개 중 0~8시
  expect(r.estimatedUsd).toBeCloseTo(2);   // 9시 이후 호출만
  expect(r.usd).toBeCloseTo(6.5);
});
it("자정을 걸친 묶음은 그 날짜에만 한 번 센다", ...);      // TZ=Asia/Seoul로 실행: process.env.TZ 설정 후 테스트
it("시작 시각이 걸친 묶음은 확정에서 빼고 그 시간 호출을 추정으로", ...);
it("확정이 없으면 usd만, 기존 합계와 같다", ...);
it("detail의 세션 금액은 늘 추정", ...);
it("startedAt이 없고 startedOn만 있으면 다음 날 0시부터 확정", ...);
```

- [ ] **Step 2: 실패 확인** — `TZ=Asia/Seoul npx vitest run test/gui-confirmedCost.test.ts test/gui-costSummary.test.ts`(테스트 파일 안에서도 시간대를 고정한다: vitest 설정이 없으면 `test/gui-confirmedCost.test.ts` 맨 위에서 `process.env.TZ`를 바꾸지 말고 로컬 시각을 `new Date(y, m, d, h)`로 만들어 시간대와 무관하게 쓴다)
- [ ] **Step 3: 구현** — 화면 쪽 `CostTab`·`StatusBar`가 새 필드로 깨지는 것은 이 task에서 타입만 맞춘다(표시는 Task 14). 기존 화면 테스트가 깨지면 `today.usd`로 옮겨 통과시킨다.
- [ ] **Step 4: 통과 확인** — `npm test`, `npm run typecheck`
- [ ] **Step 5: Commit** — `feat: 비용 읽기가 확정 금액과 추정을 합친다`

---

### Task 9: 관리 창 IPC 계약과 인자 좁히기

**Files:**
- Modify: `src/gui/shared/ipc.ts`, `src/gui/main/ipcArgs.ts`, `src/gui/preload/index.ts`
- Test: `test/gui-ipc.test.ts`, `test/gui-ipcArgs.test.ts`

**Interfaces:**
- Consumes: Task 5 `ShortcutAction`, Task 7 `CostSyncStatus`·`AppKeyChoice`, Task 1 `UiLanguage`
- Produces (spec 4.3 표의 메서드를 `AppApi`·`INVOKE_CHANNELS`에):
  - `type ManageSection = "persona" | "harness:rulebook" | "harness:skills" | "harness:mcp" | "harness:hooks" | "harness:permissions" | "harness:generated" | "harness:import" | "settings:keys" | "settings:general" | "settings:cost" | "settings:shortcuts"`
  - `type KeyStatus = { registered: boolean; changedOn?: string; check?: "ok" | "unauthorized" | "failed"; checkedAt?: string; error?: string }`
  - `type GeneralSettings = { permissionMode: SelectablePermissionMode; showThinking: boolean; theme: GuiTheme; uiLanguage: UiLanguage; rulebookNames: string[]; holidays: string[] }`(`GuiTheme`·`UiLanguage`는 `import type`)
  - `type ManageState = { section: ManageSection; keys: { api: KeyStatus; admin: KeyStatus; apiKeyId?: string }; general: GeneralSettings; prices: { model: string; price: ModelPrice; isDefault: boolean; defaultPrice?: ModelPrice }[]; startingCredit: { usd: number; startedOn?: string }; sync: CostSyncStatus; shortcuts: { action: ShortcutAction; key: string; defaultKey: string; fixed: boolean }[]; importPending: number }`
  - `type ShortcutResult = { ok: true } | { conflict: ShortcutAction } | { reject: "reserved" | "needsModifier" }`
  - `type SettingsResult = { ok: true } | { ok: false; reason: "configBroken" | "keychain" | "invalid" }`
  - `AppApi` 추가: `openManage(section?: ManageSection): Promise<void>`, `manageState(): Promise<ManageState>`, `setManageSection(s)`, `saveKey(kind, value): Promise<KeyStatus>`, `deleteKey(kind): Promise<KeyStatus>`, `checkKey(kind): Promise<KeyStatus>`, `setGeneral(patch: Partial<GeneralSettings>): Promise<SettingsResult>`, `setPrice(model: string, price: ModelPrice | null): Promise<SettingsResult>`, `resetPrices(): Promise<SettingsResult>`, `syncCost(): Promise<CostSyncStatus>`, `listAppKeys(): Promise<AppKeyChoice[]>`, `setAppKeyId(id: string): Promise<void>`, `setShortcut(action, key: string | null): Promise<ShortcutResult>`, `forceShortcut(action, key): Promise<ShortcutResult>`, `resetShortcuts(): Promise<void>`, `setRecordingShortcut(on: boolean): Promise<void>`
  - `MainToRenderer`: `settings:changed`의 `settings`를 `{ showThinking: boolean; language: "ko" | "en"; shortcuts: Record<ShortcutAction, string> }`로, 새 `{ channel: "manage:state"; state: ManageState }`
  - `ipcArgs.ts`: `parseKeyKind`, `parseKeyValue`(Task 2 `normalizeKeyInput` 기준), `parseGeneralPatch`(알려진 키만, 타입 틀리면 undefined), `parsePriceArgs`(모델 `^[a-z0-9.-]{1,100}$`, 네 칸 0~1000 유한수 또는 null), `parseShortcutArgs`(동작 id가 표에 있고 고정이 아님, 키는 `RESERVED_KEYS`가 아니고 빈 글 아님 또는 null), `parseManageSection`

- [ ] **Step 1: 실패하는 테스트** — `isMainToRenderer`가 `manage:state`·새 `settings:changed`를 받고 옛 모양(`{showThinking}`만)을 거른다. 각 `parse*`의 경계(모델 이름 101자 거절, 단가 1000.0001 거절, `quit` 동작 거절, 키 값 줄바꿈 거절).
- [ ] **Step 2~4:** `npx vitest run test/gui-ipc.test.ts test/gui-ipcArgs.test.ts` 실패 → 구현 → 통과(preload는 `INVOKE_CHANNELS`에서 자동이면 손대지 않음)
- [ ] **Step 5: Commit** — `feat: 관리 창 IPC 계약을 더한다`

---

### Task 10: 관리 창 처리기 (`manageHost.ts`)

**Files:**
- Create: `src/gui/main/manageHost.ts`
- Modify: `src/gui/main/appState.ts`
- Test: `test/gui-manageHost.test.ts`, `test/gui-appState.test.ts`

**Interfaces:**
- Consumes: Task 1~9 전부(`writeKey`·`deleteKey`·`readKey`, `checkKey`, `createCostSync` 결과, `effectiveShortcuts`·`findConflict`, `resolvePriceTable`, `writeUserConfig`, `resetStartingCredit`는 기존 `setStartingCredit` 경로 재사용)
- Produces:
  - `AppState.manage?: { section: ManageSection; bounds?: Bounds }`(틀리면 그 항목만 기본값)
  - `createManageHost(deps: { config: { read(): UserConfig; write(patch: Partial<UserConfig>): Promise<void>; reload(): Promise<void> }; keychain: { read(kind): Promise<string | undefined>; write(kind, v): Promise<void>; delete(kind): Promise<void> }; keys: { invalidate(kind: KeyKind): void }; checkKey(kind, key): Promise<"ok" | "unauthorized" | "failed">; costSync: CostSync; usage: { read(): Promise<UsageSnapshot> }; importPending(): Promise<number>; appState: { read(); write() }; today(): string; now(): Date; onSettingsChanged(): void; onStateChanged(state: ManageState): void; onKeysChanged(kind: KeyKind): void; onWarning(t: string): void })` → `AppApi`의 관리 메서드들(`manageState`·`saveKey`… 9장의 목록과 같은 이름·타입) + `refreshState(): Promise<void>`
  - 규칙:
    - `saveKey`: `normalizeKeyInput` 실패 → `{ registered: <기존>, error: "invalid" }`; 쓰기 → `keys.<kind>.changedOn = today()` → `keys.invalidate(kind)` → `checkKey` → 상태. 쓰기 실패는 `error: "keychain"`이고 날짜를 바꾸지 않음. `api` 저장이면 `costSync.apiKeyId`를 지우고 `costSync.keysChanged()`. `admin` 저장·삭제도 `keysChanged()`.
    - `deleteKey`: 지우고 `changedOn = today()`, 상태 `registered: false`.
    - `setGeneral`: 룰북 이름이 빈 배열이면 `invalid`, 기본(`["AGENTS.md","CLAUDE.md"]`)이면 키 삭제(undefined). 휴가는 정렬·중복 제거. 쓰기 뒤 `config.reload()` → `onSettingsChanged()`(showThinking·theme·uiLanguage가 바뀐 경우).
    - `setPrice(model, null)`이면 `prices`에서 그 키 삭제, 값이 기본값과 같아도 키 삭제. `resetPrices`는 `prices` 삭제.
    - `setShortcut`: 표·예약 확인 → `findConflict` 있으면 `{ conflict }`(저장 안 함) → 기본 키와 같으면 키 삭제 → 아니면 저장. `forceShortcut`은 상대 동작을 `""`로, 이 동작을 새 키로 함께 저장. 저장 뒤 `onSettingsChanged()`.
    - 모든 쓰기 실패가 "파일이 깨져 덮어쓰지 않음"이면 `configBroken`.
    - 상태가 바뀔 때마다 `onStateChanged(await manageState())`.

- [ ] **Step 1: 실패하는 테스트** (가짜 deps)

```ts
it("saveKey는 날짜를 적고 캐시를 지우고 연결을 확인한다", ...); // keychain.write("api","sk..."), config.write({ keys: { api: { changedOn: "2026-12-22" } }, costSync: {} }), invalidate("api"), check "ok"
it("saveKey 쓰기 실패면 날짜를 바꾸지 않고 error keychain", ...);
it("manageState에 키 값이 들어가지 않는다", async () => expect(JSON.stringify(await host.manageState())).not.toContain("sk-ant"));
it("setShortcut 겹침이면 저장하지 않고 conflict", ...);
it("forceShortcut은 상대를 해제한다", ...); // shortcuts: { openSessions: "", find: "CmdOrCtrl+K" }
it("기본값과 같은 키·가격은 설정에서 지운다", ...);
it("룰북 이름 둘 다 끄기는 invalid", ...);
it("깨진 설정 파일이면 configBroken", ...);
it("Admin 키 삭제는 costSync.keysChanged를 부른다", ...);
```
`test/gui-appState.test.ts`: `manage.section`이 목록 밖이면 기본값.

- [ ] **Step 2~4:** `npx vitest run test/gui-manageHost.test.ts test/gui-appState.test.ts`
- [ ] **Step 5: Commit** — `feat: 관리 창 설정 처리기를 더한다`

---

### Task 11: 관리 창 열기와 main 연결

**Files:**
- Modify: `src/gui/main/windows.ts`, `src/gui/main/windowManager.ts`, `src/gui/main/index.ts`, `src/gui/renderer/main.tsx`(`?kind=manage` 분기만, 빈 `ManageWindow` 자리 컴포넌트)
- Test: `test/gui-windowManager.test.ts`, `test/gui-windowPolicy.test.ts`(창 크기), 필요하면 `test/gui-manageWiring.test.ts`(index의 Electron 모르는 도우미를 뽑아 시험)

**Interfaces:**
- Consumes: Task 6 메뉴, Task 7 costSync, Task 10 manageHost
- Produces:
  - `AppWindowKind = "start" | "chat" | "manage"`; 관리 창 최소 760×520, 기본 1040×720(저장된 `manage.bounds`가 있으면 그 값)
  - `windowManager.manageWindowId(): number | undefined`·`setManageWindow(id | undefined)`
  - `index.ts` 연결:
    - `openManage(section?)`: 열려 있으면 앞으로(+section이 있으면 `setManageSection` 후 `manage:state`), 없으면 만든다. 메뉴·⌘,·`AppApi.openManage` 모두 이 함수.
    - 공용 기능이 없는 시작 오류 화면(`errorKind: "apiKey"`)에서도 관리 창을 열 수 있다(키 상태·저장만 동작하고 나머지 화면은 "앱을 시작하지 못해 설정을 읽을 수 없음"). API 키를 저장하면 기존 `retryApiKey` 흐름을 부른다.
    - `onSettingsChanged`: 언어·단축키·혼잣말을 모든 창에 `settings:changed`, 메뉴 재구성(`Menu.setApplicationMenu`). 언어 `system`은 `app.getPreferredSystemLanguages()[0]`(없으면 `app.getLocale()`)이 `ko`로 시작하면 `ko`.
    - `costSync.start()`는 공용 기능을 만든 뒤, `stop()`은 종료 때. 동기화가 끝나면(`onChange`) 대화 호스트마다 비용 알림을 다시 보내고 관리 창에 `manage:state`.
    - `setRecordingShortcut(on)`: 관리 창 `webContents.setIgnoreMenuShortcuts(on)`.
    - 관리 창 닫을 때 `manage.bounds` 저장.
    - `applySavedTheme`과 메뉴의 밝기 변경도 `onSettingsChanged`를 거쳐 관리 창 상태가 맞게.
- [ ] **Step 1: 실패하는 테스트** — windowManager: 관리 창 id 설정·해제, 인격 잠금과 독립. windowPolicy: `manage` 크기. index의 언어 결정 도우미 `resolveUiLanguage(setting: UiLanguage, systemLanguages: string[]): "ko" | "en"`을 `src/gui/main/language.ts`(새, Electron 모름)로 뽑아 시험(`"system", ["ko-KR"]` → ko, `["en-US"]` → en, `[]` → ko).
- [ ] **Step 2~4:** 관련 테스트 실패 → 구현 → `npm test`·`npm run typecheck`·`npm run gui:build` 통과
- [ ] **Step 5: Commit** — `feat: 관리 창을 열고 설정 변경을 모든 창과 메뉴에 알린다`

---

### Task 12: UI 언어 사전 두 벌

**Files:**
- Modify: `src/gui/renderer/messages.ts`(+ 언어를 받는 곳: 화면 진입 `main.tsx`와 `settings:changed`를 받는 각 창 최상위)
- Test: `test/gui-messages.test.ts`(새)

**Interfaces:**
- Produces:
  - `export const ko = { … }`(지금 `M` 내용, 이후 task의 새 키 포함), `export type MessageKey = keyof typeof ko`, `export const en: Record<MessageKey, string>`
  - `setLanguage(lang: "ko" | "en"): void`, `t(key: MessageKey, vars?)`(현재 언어), `useLanguage(): "ko" | "en"`(언어가 바뀌면 다시 그리게 하는 훅, 창 최상위 컴포넌트가 씀)
  - 지금 `M.xxx`를 직접 쓰는 곳이 있으면 `t("xxx")`로 바꾼다
- [ ] **Step 1: 실패하는 테스트**

```ts
it("en은 ko와 같은 키를 모두 가진다", () => expect(Object.keys(en).sort()).toEqual(Object.keys(ko).sort()));
it("자리표시자 이름이 같다", () => { for (const k of Object.keys(ko) as MessageKey[]) expect(holes(en[k])).toEqual(holes(ko[k])); });
it("setLanguage('en') 뒤 t는 영어", () => { setLanguage("en"); expect(t("send")).toBe("Send"); });
it("영어 문구에 한글이 없다", () => { for (const v of Object.values(en)) expect(v).not.toMatch(/[가-힣]/); });
```
- [ ] **Step 2~4:** `npx vitest run test/gui-messages.test.ts` 실패 → 영어 사전 작성·구현 → 전체 `npm test` 통과(화면 테스트는 기본 ko)
- [ ] **Step 5: Commit** — `feat: GUI 문구를 한국어·영어 두 사전으로 나눈다`

---

### Task 13: 관리 창 화면

**Files:**
- Create: `src/gui/renderer/manage/ManageWindow.tsx`, `Sidebar.tsx`, `KeysPage.tsx`, `GeneralPage.tsx`, `CostPage.tsx`, `ShortcutsPage.tsx`, `PlaceholderPage.tsx`, `PriceTable.tsx`
- Modify: `src/gui/renderer/main.tsx`, `src/gui/renderer/styles.css`, `src/gui/renderer/messages.ts`(새 키 ko·en)
- Test: `test/gui-manage.test.tsx`

**Interfaces:**
- Consumes: Task 9 `AppApi`·`ManageState`, Task 5 `formatAccelerator`·`parseAccelerator`, Task 12 `t`
- Produces: 화면만(다른 task가 쓰는 것 없음)
- 모양·문구는 시안과 spec 5.1~5.5 그대로. 핵심 문구 키(ko): 사이드바(`manageNavPersona` "인격", `manageNavHarness` "하네스", `manageNavSettings` "설정", 하위 항목 이름), `keysTitle` "연동과 키", `keyRegistered` "등록됨", `keyMissing` "미등록", `keyChangedOn` "{date} 변경", `keyCheckOk` "✓ 연결 정상", `keyCheckUnauthorized` "✕ 키가 맞지 않음", `keyCheckFailed` "✕ 연결 실패", `keyOptional` "선택", `adminKeyDesc` "확정 금액 동기화 · 조직 계정 전용", `appKeyId` "앱 키 ID", `appKeyAuto` "Admin 키 등록 후 자동 확인", `syncDisabled` "사용 안 함", `syncNeedsKey` "앱 키 선택 필요", `syncRunning` "동기화 중", `syncOk` "정상", `syncFailed` "실패", `syncNow` "지금 동기화", `syncNeedsAdmin` "Admin 키 필요 · 연동과 키에서 등록", `priceAddModel` "모델 추가", `resetToDefault` "기본값으로 재설정", `priceDefaultValue` "기본값 {value}", `priceInvalid` "0~1000 사이 숫자", `shortcutRecording` "새 키 입력… (Esc 취소)", `shortcutConflict` "{key}가 '{action}'과 겹칩니다. 바꾸면 '{action}'의 단축키가 해제됩니다.", `shortcutSystem` "시스템 키", `shortcutRejected` "사용할 수 없는 키", `placeholder` "준비 중", `configBroken` "설정 파일을 읽을 수 없어 저장하지 못했습니다", 일반 화면 설명 줄의 적용 시점(spec D21).

- [ ] **Step 1: 실패하는 테스트** (가짜 `window.app`)

```tsx
it("사이드바에서 고르면 setManageSection을 부르고 그 화면을 보인다", ...);
it("Admin 키 미등록이면 동기화 카드가 '사용 안 함'이고 지금 동기화가 비활성", ...);
it("키 저장 뒤 입력칸이 비고 saveKey에 값이 한 번 간다", ...);
it("가격 칸에 1000.5 → 오류 줄, setPrice 안 부름; ' 2 ' → setPrice(…, input 2)", ...);
it("가격 칸을 비우고 나가면 원래 값으로 돌아간다", ...);
it("단축키 줄을 누르고 ⌘K → conflict면 겹침 줄, 바꾸기 → forceShortcut", ...);
it("기록 중 IME 조합 키·수정키만은 무시하고 계속 기다린다", ...);
it("기록 시작·끝에 setRecordingShortcut(true/false)", ...);
it("시스템 키 줄은 눌러도 기록하지 않는다", ...);
it("룰북 이름 체크가 하나만 남으면 그것은 비활성", ...);
it("하네스 항목은 '준비 중'", ...);
it("가져오기 배지는 importPending > 0일 때만", ...);
```
- [ ] **Step 2~4:** `npx vitest run test/gui-manage.test.tsx test/gui/renderer/styleColors.test.ts test/gui-boundary.test.ts test/gui-messages.test.ts` 실패 → 구현 → 통과
- [ ] **Step 5: Commit** — `feat: 관리 창과 설정 네 화면을 만든다`

---

### Task 14: 대화 창·시작 창 반영

**Files:**
- Modify: `src/gui/renderer/side/CostTab.tsx`, `src/gui/renderer/chat/StatusBar.tsx`, `src/gui/renderer/chat/ChatWindow.tsx`, `src/gui/renderer/start/StartWindow.tsx`, `src/gui/renderer/messages.ts`
- Test: `test/gui-side-cost.test.tsx`, `test/gui-panel-status.test.tsx`, `test/gui-chatWindow.test.tsx`, `test/gui-startWindow.test.tsx`

**Interfaces:**
- Consumes: Task 8 `PeriodCost`·`CostBrief`·`CostDetail`, Task 9 `openManage`·`settings:changed`, Task 5 `matchesKey`
- 동작:
  - 비용 탭: `PeriodCost`에 확정이 있으면 "확정 $X ({시각}까지) + ≈ $Y"(`costConfirmedPlus`), 추정이 0이면 `$X`, 확정이 없으면 기존 `≈ $Y`. 세션 줄은 늘 `≈`. 3b-1의 안내 줄 키를 `syncState`별로: disabled → `syncNeedsAdmin` + "설정" 링크(`openManage("settings:keys")`), needsKeyChoice → "앱 키 선택 필요 (설정)", failed → "동기화 실패 (설정)", ok → 없음.
  - 상태 줄: 세션 `≈ $x ▸` 그대로, 툴팁의 오늘·잔액은 확정 반영(`$` / `≈ $`).
  - ⇧Tab 모드 바꾸기: `ChatWindow`가 `settings:changed.shortcuts.cyclePermissionMode`를 `matchesKey`로 확인(해제면 동작 안 함). 언어도 `setLanguage`.
  - 시작 창 키 오류 화면: "키 등록" 버튼 → `openManage("settings:keys")`.
- [ ] **Step 1: 실패하는 테스트** — 확정+추정 줄 문구, 확정만이면 `$`, disabled 안내와 링크 클릭 → `openManage("settings:keys")`, ⇧Tab을 `Alt+Shift+M`으로 바꾼 표에서 ⇧Tab은 무시·⌥⇧M은 동작, 시작 창 버튼.
- [ ] **Step 2~4:** 관련 테스트 실패 → 구현 → `npm test`·`npm run typecheck`·`npm run gui:build` 통과
- [ ] **Step 5: Commit** — `feat: 비용 탭·상태 줄에 확정 금액을 보이고 단축키·언어 설정을 대화 창에 반영한다`

---

### Task 15: 문서

**Files:**
- Modify: `CLAUDE.md`(구조 표: spec 10절 목록), `docs/gui/screens/manage-settings.md`, `docs/gui/screens/side-panel-cost.md`, `docs/gui/shortcuts.md`, `docs/roadmap.md`, `docs/suberpowers/notes/probe-results.md`("spec 3c-1 사용자 확인" = spec 11절 항목), spec 3c-1 본문(구현 중 Ruling으로 바뀐 것)
- Test: 없음(문서). `npm test`·`npm run typecheck` 한 번 더 통과 확인

- [ ] **Step 1:** 각 문서를 spec 10절대로 고친다. PRD와 다른 점(D3 서비스 이름, D9 세션 줄 추정, D7 저장 위치, D20 음소거)을 PRD에 반영.
- [ ] **Step 2:** `npm test`, `npm run typecheck`, `npm run gui:build` 통과 확인
- [ ] **Step 3: Commit** — `docs: spec 3c-1 구현을 구조 표·PRD·로드맵·사용자 확인 목록에 반영한다`
