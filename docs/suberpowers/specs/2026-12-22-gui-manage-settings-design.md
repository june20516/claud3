# 관리 창 뼈대와 설정 설계 (spec 3c-1)

로드맵 1단계(GUI) spec 3의 마지막 묶음(3c 관리 창)을 셋으로 나눈 첫째다(2026-12-22 사용자 결정).

| 묶음 | 범위 |
|---|---|
| 3a·3b-1·3b-2 | 끝남(PR #20·#21·#22) |
| **3c-1 관리 창 뼈대와 설정 (이 문서)** | 관리 창(사이드바·창 하나), 설정의 연동과 키·일반·비용·단축키, 비용 확정(Admin 키·비용 API), 가격표 편집, UI 언어(한국어·English) |
| 3c-2 하네스 | 룰북·스킬·MCP·훅·권한·생성물·가져오기 화면 |
| 3c-3 인격 | 인격 목록·프로필·에셋·만들기·관리 페이지 |

근거 문서:

- GUI PRD: `docs/gui/requirements.md` I1~I5, `docs/gui/screens/manage-settings.md`, `docs/gui/screens/manage-persona.md`(관리 창 공통), `docs/gui/screens/side-panel-cost.md`(3c 부분), `docs/gui/shortcuts.md`
- spec 3a(IPC 5절, 시각 디자인 9.9절), spec 3b-1(비용 6절), spec 3b-2
- 시안: 관리 창 시안 캔버스(2026-12-22, 사용자 승인: 사이드바 트리·면 카드 묶음·비활성 표시. 문구는 UI 라벨식으로 다시 씀)

PRD와 이 문서가 다르면 이 문서를 따르고, 다른 곳은 같은 commit에서 PRD를 고친다.

이번 작업은 PRD 항목을 미루지 않는다(사용자: "웬만하면 뭘 미루지 말자"). 뺀 것은 12절에 이유와 함께 적는다.

## 1. 목표

- ⌘,나 메뉴 "관리…"로 관리 창을 연다. 앱에 하나이고, 왼쪽 사이드바는 인격 / 하네스(룰북·스킬·MCP·훅·권한·생성물·가져오기) / 설정(연동과 키·일반·비용·단축키)을 한 트리로 펼친다. 마지막으로 본 곳을 기억한다.
- 설정 네 화면을 모두 동작하게 만든다. 인격·하네스 항목은 자리만 두고 "준비 중" 빈 화면을 보인다(3c-2·3c-3에서 채움). 가져오기 배지(바뀐 항목 수)는 이번에 단다.
- API 키·Admin 키를 키체인에 넣고 바꾸고 지우고 연결을 확인한다.
- Admin 키가 있으면 비용 API로 확정 금액을 맞추고, 보조 패널 비용 탭과 상태 줄 툴팁이 "확정 + 추정"으로 보인다. 없으면 동기화는 "사용 안 함"이고 지금처럼 추정만 보인다.
- 가격표를 고치면 이후 비용 기록이 그 단가를 쓴다.
- UI 언어를 한국어 / English / 시스템 따르기로 고른다. GUI 화면 문구와 앱 메뉴만 바뀐다.
- 단축키 목록을 보고 바꾸고, 겹침을 확인하고, 기본값으로 되돌린다.

## 2. 앞의 결정에서 가져오는 것

- 화면은 순수 모듈만 import하고, 파일·키체인·네트워크는 main이 한다. main에서 Electron을 아는 파일은 `index.ts`·`windows.ts`뿐이다.
- 화면 문구는 `messages.ts` 키로, 색은 `theme/yuzu.css`의 `--c-*` 변수로만 쓴다. 디자인은 유자 F "하프 틴트 & 헤어라인".
- 화면 문구는 짧은 라벨·상태·명사형으로 쓴다("~해요" 설명체를 쓰지 않음, 2026-12-22 사용자 지적). 3b까지 쓴 기존 문구는 이번에 고치지 않는다(영어 사전만 새로 씀).
- 앱 설정은 `config.json`(`src/userConfig.ts`, `writeUserConfig`는 잠금 안에서 patch 키만 바꿈). 호출 단위 비용 기록은 `usage/YYYY-MM.jsonl`, 시작 잔액·누적은 `usage.json`.
- API 키는 키체인 서비스 `anthropic-api`. 키를 화면·파일·로그에 남기지 않는다.
- 자동 테스트에서 실제 API·실제 Electron을 쓰지 않는다.

## 3. 이 spec에서 새로 정한 것

| # | 결정 | 근거 |
|---|---|---|
| D1 | 관리 창은 시작 창·대화 창과 같은 렌더러의 `?kind=manage` 창이다. 앱에 하나만 두고, 이미 열려 있으면 앞으로 가져온다. 창 크기·마지막 화면은 `gui/state.json`의 `manage`에 둔다 | PRD 관리 창 공통 |
| D2 | 키체인 읽기·쓰기·지우기는 `security` 명령으로 한다. 값을 쓸 때는 명령 인자가 아니라 `security -i`의 stdin으로 넘긴다. 저장할 수 있는 키 글은 앞뒤 공백을 자른 출력 가능한 ASCII(0x20–0x7E) 500자까지다 | 인자는 프로세스 목록에 잠깐이라도 보인다. 네이티브 모듈(keytar)은 Electron 빌드·서명 부담. `security -i`는 한 줄이 4096바이트를 넘으면 나머지를 별도 명령으로 실행하고, 줄바꿈·NUL은 명령을 나누거나 값을 자른다 |
| D3 | Admin 키는 키체인 서비스 `anthropic-admin-api`. 키를 바꾸거나 지운 날은 `config.json`의 `keys.<api|admin>.changedOn`(로컬 날짜)에 둔다. 키 값은 화면으로 보내지 않는다(등록 여부·날짜·연결 결과만) | PRD I1 |
| D4 | API 키를 바꾸면 이미 열린 대화도 다음 연결(자동 재연결·`/clear`·세션 교체·새 창)부터 새 키를 쓴다(진행 중 턴은 그대로). 공용 기능은 키를 `apiKey()` 함수로 들고, SDK 실행기는 연결을 열 때마다 baseOptions의 `env`를 이 함수로 다시 만든다(`createClaudeSdkRunner`에 `env?: () => Promise<Record<string,string>>`). 모델 클라이언트(`ModelClient`)도 부를 때마다 키를 읽는다 | 열린 대화를 끊지 않고, 키를 바꾸려고 창을 다시 열 필요가 없다 (검토 지적: 지금은 키가 실행기 생성 때 env에 고정됨) |
| D5 | 가격표는 `config.json`의 `prices`에 기본값과 다른 모델만 둔다(모델별 네 칸 전체). 기본값으로 되돌리면 그 키를 지운다. 가격표에 없는 모델은 추가할 수 있다 | 기본값이 바뀌면 손대지 않은 모델은 새 기본값을 따른다 |
| D6 | 비용 기록은 기록할 때의 가격표로 계산한 금액을 적는다. 이번부터 `UsageCall`에 모델별 금액 `modelUsd?: Record<모델, USD>`를 함께 적고(하네스 타입 `UsageByModel`은 건드리지 않음), 비용 탭의 모델별 금액은 이 값을 쓴다(옛 줄은 지금 가격표로 어림) | 단가를 바꿔도 지난 기록이 바뀌지 않는다. 줄 합계와 모델별 금액이 어긋나지 않는다 |
| D7 | 확정 금액은 1시간 묶음(`time_bucket_width=1h`)으로 받아 `usage/confirmed.json`에 둔다(`usage.json`이 아님). 앱 키 id(`api_key_ids[]`)로 거른다 | 로컬 날짜로 나누고 `data_refreshed_at`에서 정확히 자르려면 시간 단위가 필요하다. `usage.json`은 턴마다 쓰여 다투지 않게 따로 둔다 |
| D8 | 기간 금액 = 확정(기간 안이고 받은 범위 안에 통째로 들어가며 끝이 기준 시각 이하인 묶음의 합) + 추정(그 밖의 호출 기록의 합). 기준 시각은 `data_refreshed_at`을 시간 단위로 내린 값. 기간 경계에 걸친 묶음은 확정에서 빼고 그 시간의 호출을 추정에 넣는다. 받은 범위의 시작은 `confirmed.json`의 `coveredFrom`이고, 그 앞 시간은 0이 아니라 추정으로 본다 | PRD "확정 $X (…까지) + 추정 $Y". 정각이 아닌 시간대의 이중 계산과, 받지 않은 시간을 0으로 세는 누락을 막는다 |
| D9 | 세션 금액은 늘 추정이다. 비용 API에는 세션이 없다. 상태 줄의 세션 금액은 `≈`를 유지하고, 툴팁의 오늘·잔액만 확정 금액을 쓴다. 오늘은 모두 확정이면, 잔액은 뺀 사용분이 모두 확정분이면 `≈` 없이 보이고 아니면 `≈`를 붙인다 | 나눠 붙이는 어림은 확정이라 부를 수 없다 |
| D10 | 앱 키 id는 Admin API 키 목록(`GET /v1/organizations/api_keys`, `status=active`)의 `partial_key_hint`(앞부분 `...` 뒷부분)를 앱 키의 앞뒤와 맞춰 찾는다. 하나면 자동으로 정하고, 없거나 여럿이면 목록에서 고르게 한다. 정한 id는 `config.json`의 `costSync.apiKeyId`. API 키를 바꾸면 지우고 다시 찾는다 | 사용자가 id를 몰라도 된다 |
| D11 | 동기화 범위: 시작 잔액 날짜(`startedOn`, 없으면 지난달 1일)부터 지금까지, 단 최근 365일·2026-01-01 이후. 31일씩 나눠 부르고 `has_more`·`next_page`를 따른다. 자동 동기화는 앱 시작 때와 1시간마다, 수동은 "지금 동기화". 동시에 하나만 돈다 | API 제약(한 요청 31일, 최근 365일) |
| D12 | Admin 키가 없으면 동기화 코드는 부르지 않는다. 설정 화면의 동기화 칸은 "사용 안 함" 배지·흐린 글·점선 상자·비활성 버튼(시안 그대로), 비용 탭은 "확정 금액 동기화 · Admin 키 필요 (설정)" | 사용자 결정(2026-12-22): 코드는 만들고 연결 안 하면 비활성 |
| D13 | UI 언어는 라이브러리 없이 `messages.ts`에 `ko`·`en` 두 사전을 둔다. `en`은 `ko`와 같은 키를 모두 가져야 한다(타입으로 강제). `config.json`의 `uiLanguage`(`system`·`ko`·`en`), `system`은 운영체제 언어가 `ko`로 시작하면 한국어, 아니면 English | 문구 수 약 230개, 의존성 불필요 |
| D14 | UI 언어는 GUI 화면 문구와 앱 메뉴에만 적용한다. 명령 결과(`command:print`)·하네스 경고·인격의 말·터미널은 한국어 그대로 | PRD I4 "이번 단계는 GUI 화면 문구만" |
| D15 | 언어·밝기·혼잣말·단축키를 바꾸면 main이 모든 창에 `settings:changed`를 보내고 메뉴를 다시 만든다. 창을 다시 열 필요 없다 | 바로 보여야 한다 |
| D16 | 단축키 표 하나(`src/gui/shared/shortcuts.ts`, 순수)에 동작 id·기본 키·바꿀 수 있는지·어디서 받는지(메뉴/화면)를 둔다. 바꾼 키만 `config.json`의 `shortcuts`(동작 id → 키 글)에 둔다. 메뉴 단축키는 main이 이 표로 만들고, 화면이 받는 키(⇧Tab 모드 바꾸기)는 같은 표를 받아 쓴다 | 메뉴와 화면이 어긋나지 않는다 |
| D17 | 바꿀 수 없는 키: ⌘Q(종료), ⌘W(창 닫기), Esc(중단·닫기), 편집 역할 키(⌘C·⌘V·⌘X·⌘A·⌘Z·⇧⌘Z). 다른 동작에 이 키들을 줄 수도 없다. 다른 동작에 줄 수 없는 키에는 수정키를 붙인 Enter·↑·↓·Esc·←·→·Home·End·Backspace·Delete 조합(⌘←·⌥⌫ 등, 입력창이 먼저 처리)과 메뉴 역할 키 ⌘H·⌥⌘H(숨기기·다른 앱 숨기기)·⌘M(최소화)도 든다. 목록에서 ⌘Q·⌘W·Esc는 "시스템 키"로 보인다 | PRD I5. 입력창·메뉴 역할이 먼저 먹어 단축키가 동작하지 않는다 |
| D18 | 겹침: 새 키가 다른 동작의 키와 같으면 그 줄 바로 아래에 "<키>가 '<동작>'과 겹칩니다. 바꾸면 '<동작>'의 단축키가 해제됩니다" + 취소/바꾸기. 바꾸면 그 동작은 단축키 없음이 된다(`shortcuts`에 빈 글). `=`와 `Plus`는 같은 자판 키라 같은 키로 본다 | 시안 승인 |
| D19 | 키 입력은 수정키(⌘·⌥·⇧·⌃) 하나 이상 + 일반 키 하나여야 한다. ⇧만 붙은 글자 키는 받지 않는다(입력창에 글자를 못 쓰게 됨). 예외는 표가 허용한 키(⇧Tab)뿐 | 입력을 깨지 않는다 |
| D20 | 단축키 목록에는 지금 있는 동작만 보인다. 음소거(⇧⌘M)는 음성이 생길 때(로드맵 음성 단계) 더한다. 관리 창(⌘,)은 이번에 더한다 | 소리 낼 것이 없다 |
| D21 | 설정은 바꾸면 바로 저장한다(저장 버튼 없음). 키 입력만 "저장" 버튼이 있다. 적용 시점: 룰북 파일 이름은 다음 연결부터(공용 기능의 `resolveConfig`가 연결마다 `config.json`을 다시 읽음), 기본 권한 모드는 새 대화·새 창부터(시작 모드이므로), 휴가는 다음에 인격을 열 때부터(인격 런타임이 열 때 받음), 혼잣말·밝기·언어·단축키·가격표는 바로. 화면 설명 줄에 각 시점을 적는다 | 시안. 검토 지적: 지금 공용 기능은 부팅 때 읽은 설정을 고정해 들고 있으므로 설정을 함수로 읽게 바꾼다 |
| D23 | 잔액 계산의 시작점은 시작 잔액을 정한 **시각**이다. `usage.json`에 `startedAt`(ISO 시각)을 더하고 `resetStartingCredit`이 함께 쓴다. 그 시각 이후 사용분을 확정+추정(D8)으로 뺀다. `startedAt`이 없는 옛 파일은 `startedOn`의 다음 날 0시(로컬)부터 그렇게 빼고 그 전은 지금처럼 `spentUsd`(추정)로 둔다. `startedOn`도 없으면 잔액에는 확정을 쓰지 않는다. 잔액은 뺀 사용분이 모두 확정분일 때만 `≈` 없이 보이고, 추정이 조금이라도 섞이면(시작 시각 뒤 추정 금액이 0이 아니거나, 잔액에 쓸 기록 파일을 읽지 못했으면) `≈`다. 반 센트 아래를 부동소수점 오차로 보는 것은 `startedOn`만 있는 옛 파일의 그 전 사용분(`spentUsd`에서 뺀 나머지)에만 쓴다 | 그날 0시부터 빼면 시작 잔액에 이미 빠진 사용분을 두 번 뺀다 (검토 지적) |
| D22 | 연결 확인: API 키는 `GET /v1/models?limit=1`, Admin 키는 `GET /v1/organizations/me`. 결과는 "✓ 연결 정상" / "✕ 키가 맞지 않음"(401·403) / "✕ 연결 실패"(그 밖). 저장할 때 한 번 자동으로 확인하고, 확인이 실패해도 저장은 한다 | 토큰을 쓰지 않는 가벼운 호출 |

## 4. 관리 창 (GUI main·화면)

### 4.1 창

- `windows.ts`의 `AppWindowKind`에 `manage`를 더한다(최소 크기 760×520, 기본 1040×720). 보안 옵션·CSP는 다른 창과 같다.
- 메뉴: 앱 메뉴에 "관리…"(⌘,), 파일 메뉴는 그대로. 시작 창·대화 창이 없어도 메뉴로 열 수 있다.
- `windowManager`는 관리 창을 인격 잠금과 상관없이 따로 기억한다(`manageWindowId`).
- 화면을 닫으면 상태를 저장한다. 다시 열면 마지막 화면(`section`)으로 연다. 처음은 설정 › 연동과 키.
- 화면은 첫 `manage:state`와 `manage:navigate`에서만 바꾼다. 그 밖의 `manage:state`의 `section`은 따르지 않는다.
- 시작 오류 화면(키 오류, 공용 기능 없음)에서도 관리 창의 모든 섹션이 동작한다. 앱 설정은 `config.json`을 직접 읽고 쓰고, 가져올 설정 수만 0이다.

### 4.2 화면 구성 (`src/gui/renderer/manage/`)

- `ManageWindow.tsx`: 사이드바 + 내용. 사이드바는 시안 그대로(인격 / 하네스 하위 7 / 설정 하위 4, 고른 항목은 `--c-brand-tint` 바탕 + 왼쪽 2px 유자 선, 키보드로 ↑↓ 이동·Enter).
- 가져오기 배지: main이 `pendingCount`(가져올 설정 수, 3b까지의 `checkImportChanges`와 같은 계산)를 `manage:state`로 보낸다. 0이면 배지 없음.
- 인격·하네스 항목: 빈 화면 "준비 중"(제목은 그 항목 이름).
- 설정 네 화면은 `KeysPage`·`GeneralPage`·`CostPage`·`ShortcutsPage`. 묶음은 면 카드(`--c-surface` + 헤어라인 + 둥근 8px).

### 4.3 IPC (`src/gui/shared/ipc.ts`)

화면이 부르는 것(`AppApi`에 더함, 모두 main으로 invoke):

| 메서드 | 하는 일 |
|---|---|
| `openManage(section?)` | 관리 창 열기(대화 창의 비용 탭 "설정" 링크도 씀) |
| `manageState()` → `ManageState` | 키 상태·일반 설정·비용 설정·단축키·동기화 상태·가져오기 수 |
| `setManageSection(section)` | 마지막 화면 저장 |
| `saveKey(kind, value)` → `KeyStatus` | 키체인에 저장 → 연결 확인 → 상태. `value`는 이 호출로만 넘어오고 main은 기록하지 않는다. 실패는 `error` 코드 |
| `deleteKey(kind)` → `KeyStatus` | 지우기(화면이 먼저 확인 시트를 띄움) |
| `checkKey(kind)` → `KeyStatus` | 연결 확인 |
| `setGeneral(patch)` | 권한 모드·혼잣말·밝기·UI 언어·룰북 이름·휴가 |
| `setPrice(model, price \| null)` | 한 모델 단가 바꾸기 / 기본값으로(null) |
| `resetPrices()` | 가격표 전체 기본값 |
| `syncCost()` → `CostSyncStatus` | 지금 동기화 |
| `listAppKeys()` → `AppKeyChoice[]` | 앱 키 id를 못 찾았을 때 고를 목록(이름·hint·생성일) |
| `setAppKeyId(id)` | 고른 키 id 저장 |
| `setShortcut(action, key \| null)` → `ShortcutResult` | 바꾸기(null은 기본값). 겹치면 바꾸지 않고 `{ conflict: action }` |
| `forceShortcut(action, key)` | 겹침 확인 뒤 바꾸기(상대 동작은 해제) |
| `resetShortcuts()` → `SettingsResult` | 전체 기본값 |
| `setRecordingShortcut(on)` | 단축키를 기록하는 동안 메뉴 단축키를 멈춤 |

main → 화면: `settings:changed`(혼잣말·언어·단축키 표, 모든 창. 밝기는 main이 `nativeTheme`에 적용), `manage:state`(관리 창만, 상태가 바뀔 때마다), `manage:navigate { section }`(관리 창을 그 화면으로 여는 요청. 일반 상태 갱신과 구별), `cost:summary`는 확정분을 담는다(5.4).

타입(요지):

```ts
type KeyKind = "api" | "admin";
// 실패는 문구가 아니라 코드로 넘기고 화면이 사전에서 문구를 고른다
type KeyErrorCode = "invalid" | "keychain" | "configBroken" | "configWrite";
type KeyStatus = { registered: boolean; changedOn?: string; check?: "ok" | "unauthorized" | "failed"; checkedAt?: string; error?: KeyErrorCode };
type CostSyncErrorCode = "auth" | "network" | "format" | "write";
type CostSyncStatus =
  | { state: "disabled" }                       // Admin 키 없음
  | { state: "needsKeyChoice" }                 // 앱 키 id를 못 정함
  | { state: "idle" | "running"; syncedAt?: string; refreshedAt?: string; lastError?: CostSyncErrorCode };
type ShortcutResult =
  | { ok: true }
  | { ok: false; reason: "configBroken" }
  | { conflict: ShortcutAction }
  | { reject: "reserved" | "needsModifier" | "invalid" };
type UiLanguage = "system" | "ko" | "en";
```

인자 좁히기는 `ipcArgs.ts`에 더한다: 키 글은 출력 가능한 ASCII 500자 이하(0x20–0x7E, 비어 있지 않음. 틀리면 `invalid` 상태), 단가는 0 이상 1,000 이하 유한수, 모델 이름은 1~100자 `[a-z0-9.-]`, 단축키는 바꿀 수 있는 동작과 100자 이하 글(글의 뜻은 처리기가 `validateAccelerator`로 본다).

## 5. 설정 화면별 동작

### 5.1 연동과 키 (`KeysPage`)

- 카드 둘(API 키, Admin 키 "선택"). 상태 배지 "등록됨"/"미등록", "<날짜> 변경", 연결 결과.
- 버튼: 등록됨이면 "연결 확인 / 바꾸기 / 지우기", 미등록이면 "등록". 바꾸기·등록은 카드 아래에 가린 입력칸(`type=password`) + 취소/저장을 연다. 입력칸 값은 저장 직후·취소 때 비운다.
- 지우기는 확인 시트("API 키를 지울까요? 대화를 열 수 없게 됩니다" / "Admin 키를 지울까요? 확정 금액 동기화가 꺼집니다").
- 키체인 실패는 사전 문구만 보인다(종료 코드는 보이지 않음). `invalid`·`keychain` 실패면 입력칸을 그대로 둔다.
- Admin 카드 아래 줄: "앱 키 ID" + 정한 id 또는 "—", 못 정했으면 "고르기" 버튼(목록 시트: 이름·hint·만든 날).
- API 키가 없을 때(시작 오류 화면 `errorKind: "apiKey"`)는 시작 창의 "키 등록" 버튼이 관리 창 › 연동과 키를 연다. 저장에 성공하면 시작 창은 공용 기능을 다시 만든다(3a의 시작 단계 재시도).

### 5.2 일반 (`GeneralPage`)

시안 그대로: 기본 권한 모드(select, `PERMISSION_MODE_DESCRIPTIONS` 문구), 혼잣말 보이기, 화면 밝기(시스템/밝게/어둡게), UI 언어(시스템 따르기/한국어/English), 룰북 파일 이름(`AGENTS.md`·`CLAUDE.md` 체크, 둘 다 끌 수는 없음 → 마지막 하나는 비활성), 개인 휴가(날짜 더하기·칩 빼기, 정렬, 중복 무시).

- 저장은 `writeUserConfig`. 룰북 이름을 기본(둘 다 켬, 순서 `AGENTS.md`→`CLAUDE.md`)으로 돌리면 키를 지운다.
- 메뉴의 혼잣말·밝기와 같은 값이다(어느 쪽에서 바꿔도 `settings:changed`).

### 5.3 비용 (`CostPage`)

- 시작 잔액: 금액·날짜, "바꾸기"는 3b-1의 `StartingCreditSheet`를 재사용.
- 가격표 표: 모델·입력·출력·캐시 쓰기·캐시 읽기(1M 토큰당 USD). 칸을 고치고 포커스를 떠나거나 Enter면 저장. 기본값과 다른 칸은 유자 테두리, 그 줄 끝에 "기본값 <값>" 버튼(누르면 그 모델 기본값). 기본 줄은 "기본". "모델 추가"는 표 끝에 빈 줄(모델 이름 입력), "기본값으로 재설정"은 확인 시트 뒤 전체. 숫자가 아니거나 범위 밖이면 칸 아래 "0~1000 사이 숫자"이고 저장하지 않는다.
- 표 아래: "웹 검색 요청당 $0.01 별도 · 변경한 단가는 이후 기록부터 적용".
- 확정 금액 동기화 카드: 제목 + 상태 배지("사용 안 함"/"앱 키 선택 필요"/"동기화 중"/"정상"/"실패"), 마지막 동기화·데이터 기준·자동 동기화(시작 시 · 1시간마다), "지금 동기화". 실패면 이유 한 줄(인증 실패 / 연결 실패 / 응답 형식 오류 / 저장 실패).

### 5.4 비용 반영 (보조 패널·상태 줄)

- `costSummary.ts`의 `detail`·`brief`가 `confirmed.json`을 함께 읽는다. 오늘·이번 달·잔액 줄은 확정이 있으면 `{ confirmedUsd, confirmedUntil, estimatedUsd }`, 없으면 지금처럼 추정만.
- 잔액 = 시작 잔액 − (시작 시각(D23) 이후 확정 + 기준 시각 뒤 추정). 시작 시각이 걸친 시간 묶음은 확정에서 빼고 그 시간의 호출 기록(추정)을 쓴다. 확정이 없으면 지금 계산(`usage.json`)과 같다.
- 비용 탭: 확정이 있으면 줄마다 "확정 $X (<기준 시각>까지) + ≈ $Y", 모두 확정이면 `$X`. 동기화가 실패했으면 "동기화 실패"와 관리 창 › 비용 링크만 보인다(이유는 관리 창에서). 세션 줄은 `≈`만(D9). 3b-1의 안내 줄 "확정 금액 맞추기는 다음 단계에서…"는 D12 문구로 바꾼다.
- 상태 줄: 세션 금액 `≈ $0.42 ▸`는 그대로, 툴팁의 오늘·잔액은 확정 금액을 쓰고 D9·D23대로 `≈`를 붙인다.
- 턴별 줄의 모델 금액은 D6.

### 5.5 단축키 (`ShortcutsPage`)

- 시안 그대로. 줄을 누르거나 Enter면 "새 키 입력… (Esc 취소)" 상태가 되고, 다음 keydown을 받아 `parseAccelerator`로 바꾼다. 받을 수 없는 키(D17·D19)면 그 줄에 "사용할 수 없는 키" 한 줄.
- 겹침은 D18. 기본값과 다르면 "기본값 <키>" 버튼, 위에 "기본값으로 재설정".
- 기록 중에는 메뉴 단축키가 먼저 먹지 않게 main이 `setIgnoreMenuShortcuts(true)`로 막고, 끝나면 푼다(관리 창 `webContents`만).
- 아래 줄: "대화 압축: 메뉴 전용".

## 6. 코어·main 변경

### 6.1 `src/userConfig.ts`

`UserConfig`에 더한다(모두 선택, 틀린 값은 그 값만 경고하고 버림, 기존 규칙과 같다):

- `uiLanguage?: UiLanguage`
- `prices?: Record<string, ModelPrice>`(네 칸 모두 0 이상 1,000 이하 유한수인 항목만)
- `shortcuts?: Record<string, string>`(표에 있는 동작 id, 빈 글 = 해제)
- `keys?: { api?: { changedOn: string; changedAt?: string }; admin?: { changedOn: string; changedAt?: string } }`(`changedAt`은 바꾼 시각 ISO, 틀리면 그 값만 버림)
- `costSync?: { apiKeyId?: string }`

### 6.2 키체인 (`src/auth.ts` 확장)

- `readApiKey`(그대로), `readKey(kind)`(없으면 undefined, Admin 키는 `readKey("admin")`), `writeKey(kind, value)`(`security -i`에 `add-generic-password -U -a <사용자> -s <서비스> -w <값>`을 stdin으로; 값의 따옴표·역슬래시는 security 명령 문법대로 감싼다. D2의 글자·길이 제한을 넘으면 실행하지 않는다), `deleteKey(kind)`(없으면 성공으로 봄). 실행기는 주입(테스트는 가짜).
- 앱 공용 기능의 `apiKey`를 `apiKey()` 함수로 바꿔 실행기·모델 클라이언트를 만들 때마다 읽는다(D4). 키체인 읽기는 바꿀 때만 다시 하고 그사이엔 메모리에 둔다.

### 6.3 가격표 (`src/harness/pricing.ts`)

- `resolvePriceTable(overrides?)` → `DEFAULT_PRICE_TABLE`에 덮은 새 표(I/O 없음).
- 지금 `estimateCost*`를 기본 표로 부르는 곳(`harness/session.ts`·`app/conversation.ts`·`app/recordingModelClient.ts`·`harness/model/anthropic.ts`·`persona/create.ts`·`gui/main/costSummary.ts`)은 공용 기능의 `priceTable()`(설정이 바뀌면 새 값)을 받아 쓴다. 하네스 세션은 `deps.priceTable?: () => PriceTable`.
- `usageLog.ts`: `UsageCall.modelUsd?`를 더하고(D6), 쓰는 쪽은 채운다. 읽을 때 없거나 틀리면 그 키를 버린다.

### 6.4 비용 동기화 (`src/gui/main/costSync.ts`, Electron 모름)

```ts
createCostSync({
  adminKey: () => Promise<string | undefined>,
  appKey: () => Promise<string | undefined>,
  fetch: FetchLike,             // 테스트는 가짜
  dir: string, now: () => Date,
  startedOn: () => Promise<string | undefined>,
  readKeyId: () => string | undefined,   // costSync.apiKeyId
  writeKeyId: (id: string | undefined) => Promise<void>,
  apiKeyChangedAt?: () => string | undefined,  // keys.api.changedAt
  onChange: (status: CostSyncStatus) => void,
  onWarning: (text: string) => void,
  setTimer?,
}) → { status(), syncNow(), start(), stop(), keysChanged(), listAppKeys() }
```

- 키 id 찾기(D10): hint의 앞부분(`...` 앞)과 뒷부분(뒤)이 앱 키의 접두어·접미어와 같은 active 키. 키 목록은 `limit=1000`으로 쪽마다 `after_id`.
- 비용 호출: `GET https://api.anthropic.com/v1/organizations/analytics/cost`, 헤더 `x-api-key`(Admin 키)·`anthropic-version: 2026-10-21`·`anthropic-beta: analytics-usage-cost-2026-08-24`, 쿼리 `starting_at`·`ending_at`·`time_bucket_width=1h`·`api_key_ids[]=<id>`. 응답 행의 `cost.amount`(센트 단위 소수 문자열) ÷ 100 = USD, `currency`가 `USD`가 아니면 그 행을 버리고 한 번 경고.
- `usage/confirmed.json`: `{ apiKeyId, refreshedAt, syncedAt, coveredFrom, hours: { "<ISO 시각(UTC 정각)>": usd } }`(임시 파일 → rename). 키 id가 바뀌면 `hours`를 비운다. 앞 범위는 같은 키이고 앞 파일의 확정(앞 기준 시각까지)이 이번 범위 시작에 닿을 때만 잇는다. 아니면 앞 묶음을 버리고 `coveredFrom`을 이번 범위 시작으로 둔다. `coveredFrom`이 없는 파일은 확정으로 쓰지 않는다. API 키를 바꾸면 관리 창이 `keys.api.changedAt`(바꾼 시각)을 적고, 동기화의 `coveredFrom`은 그 시각(정각으로 올림)보다 이르지 않다 — 그 앞은 옛 키로 쓴 시간이라 새 키의 빈 행으로 확정 0이 되지 않고 추정으로 남는다. 응답에 기준 시각이 없으면 `refreshedAt`은 이번 범위 시작이다(앞 범위를 이었으면 그 앞의 남긴 묶음만 확정). 화면 금액은 동기화가 `disabled`·`needsKeyChoice`가 아니고, `lastError`가 `write`가 아니고, 파일의 `apiKeyId`가 설정의 `costSync.apiKeyId`와 같을 때만 이 파일을 쓴다(D12, 키를 바꾼 뒤 다음 동기화 전에는 옛 키 파일을 쓰지 않음, 동기화가 network·auth·format으로 실패해도 앞 확정 값은 그대로 씀). 동기화는 설정에 키 id가 있어도 매번 지금 키체인의 앱 키와 hint로 맞춰 본다: 하나로 정해지면 그 id, 하나로 정해지지 않거나 앱 키를 읽지 못하거나 키 목록을 받지 못하면 저장된(직접 고른) id(저장된 id가 없을 때 키 목록 실패는 그 오류), 그것도 없으면 `needsKeyChoice`다. 새 키는 저장했지만 설정 쓰기가 실패해 옛 id가 남은 경우에도 옛 키로 받지 않기 위해서다(재시작 뒤에도 같다). 저장된 id와 다른 id로 바로잡을 때는 키를 바꾼 시각을 알 수 없으므로 그 동기화 시각을 `keys.api.changedAt`으로 보고, 새 id와 함께 설정 쓰기 한 번에 저장한다. 그래서 다음 동기화부터도 그 앞 시간은 추정으로 남는다. 저장하지 못하면 `write`로 끝나고 비용은 받지 않는다. 키를 저장·삭제하거나 멈추기 전에 시작한 동기화는 결과를 쓰지 않는다. 365일보다 오래된 묶음은 지운다.
- 410(쪽 커서 만료, 데이터가 그사이 갱신됨)은 그 구간을 첫 쪽부터 한 번 다시 받는다. 두 번째도 410이면 "연결 실패"로 보고 다음 시각에 다시.
- 금액은 그 달이 끝나고 약 7일까지 바뀔 수 있으므로 동기화는 늘 범위 전체를 다시 받아 덮어쓴다(늘어난 부분만 받지 않는다).
- 실패: 401·403은 "인증 실패", 네트워크·5xx는 "연결 실패"(다음 시각에 다시), 형식이 틀리면 "응답 형식 오류". 실패해도 앞의 확정 값은 그대로 둔다. Admin 키 값은 오류 문구·경고에 넣지 않는다.
- `index.ts`가 `whenReady` 뒤 `start()`(Admin 키가 있을 때만 첫 동기화와 1시간 타이머), 종료 때 `stop()`. 키를 저장·삭제하면 다시 시작하거나 멈춘다. 동기화가 끝나면 열린 대화 창마다 `cost:summary`를 다시 보낸다.

### 6.5 UI 언어

- `messages.ts`: `export const ko = {…}`(지금 `M`의 내용)과 `export const en: Messages = {…}`(`type Messages = Record<keyof typeof ko, string>`). `t(key, vars)`는 현재 언어 사전을 본다. 언어는 `settings:changed`·첫 상태로 정하고, 바뀌면 화면을 다시 그린다(React 상태 하나).
- `{count}` 같은 자리표시자는 두 사전이 같은 이름을 써야 한다(테스트로 확인).
- 메뉴 문구: `menu.ts`의 문구를 `src/gui/main/menuLabels.ts`의 `ko`·`en` 표로 옮긴다(main 전용, 화면 사전과 따로).
- 영어 문구도 UI 라벨식(짧게, Title case 아닌 Sentence case).

### 6.6 단축키 (`src/gui/shared/shortcuts.ts`, 순수)

- `SHORTCUT_ACTIONS`: `newConversation`(⌘N)·`newWindow`(⇧⌘N)·`openProject`(⌘O)·`openSessions`(⌘K)·`openManage`(⌘,)·`closeWindow`(⌘W, 고정)·`quit`(⌘Q, 고정)·`togglePersonaPanel`(⌘B)·`toggleSidePanel`(⌥⌘B)·`find`(⌘F)·`focusInput`(⌘L)·`interrupt`(Esc, 고정, 화면)·`zoomIn`(⌘+)·`zoomOut`(⌘−)·`zoomReset`(⌘0)·`cyclePermissionMode`(⇧Tab, 화면). 키 글은 Electron accelerator 형식(`CmdOrCtrl+Shift+N`).
- `parseAccelerator(keyboardEvent 모양)` → 키 글·거절 이유·무시, `validateAccelerator(키 글)`, `formatAccelerator(키 글)` → `⇧⌘N`, `effectiveShortcuts(overrides)` → 동작별 키, `findConflict(table, action, key)`, `matchesKey(키 글, event)`. 키 이름은 `KeyboardEvent.code`로 정한다(12절의 알려진 한계).
- 화면의 ⇧Tab 처리(`InputBox` 등)는 이 표의 `cyclePermissionMode` 키를 본다.

## 7. 오류 처리

| 상황 | 동작 |
|---|---|
| 키체인 쓰기 실패 | 카드에 사전 문구(`keychain`, 키체인이 형식·길이로 거절하면 `invalid`). 입력칸은 그대로 |
| API 키를 바꿨는데 설정(바꾼 날·시각, 키 id 지우기)을 쓰지 못함 | 키는 저장된 채 카드에 `configBroken`·`configWrite`, 동기화는 멈추고 "쓰기 실패"(`lastError: "write"`)로 두며 그동안 확정 금액을 쓰지 않는다. 다음 동기화(지금 동기화·재시작)는 키체인의 새 키를 hint로 맞춰 옛 id를 바로잡고 그 시각을 바꾼 시각으로 함께 저장한다(6.4) |
| 연결 확인 실패 | 저장은 유지, 상태 "✕ 키가 맞지 않음"/"✕ 연결 실패" |
| `config.json`이 깨져 쓰기 거절 | 그 설정 줄 아래 "설정 파일을 읽을 수 없어 저장하지 못했습니다" |
| 동기화 실패 | 5.3 배지 "실패" + 이유, 앞 확정 값 유지(쓰기 실패 `write`만은 키 id와 파일의 짝을 믿을 수 없어 확정을 쓰지 않음) |
| `confirmed.json`이 깨짐 | 경고 한 번, 없는 것으로 보고 다음 동기화 때 새로 씀 |
| 시작 잔액 저장 실패 | 시트에 사전 문구(`creditSaveFailed`). main은 코드(`write`)만 돌려준다 |
| 단축키 겹침·금지 키 | 5.5 |
| 관리 창이 열린 채 설정 파일이 밖에서 바뀜 | 이번 범위에서 감시하지 않는다. 다시 열면 읽는다 |

## 8. 터미널

- 터미널 화면은 바뀌지 않는다. 다만 `config.json`의 가격표가 터미널 비용 기록에도 쓰인다(같은 공용 기능).
- 터미널에서도 Admin 키가 있으면 `/cost`가 확정분을 보이게 할지는 범위 밖(12절).

## 9. 테스트

- 순수: `shortcuts.ts`(파싱·표시·겹침·금지 키·⇧ 글자 거절), `resolvePriceTable`, 확정+추정 합치기(기간 경계·기준 시각 내림·로컬 날짜·세션 줄 추정), hint 맞추기, `messages` 두 사전 키·자리표시자 일치, `userConfig` 새 키 검증.
- main(가짜 fetch·가짜 security·가짜 Electron): 키 저장이 stdin으로만 값을 넘김(인자에 값 없음), 동기화 쪽 나누기·`has_more`·센트 환산·통화 거르기·401/5xx·Admin 키 없음이면 fetch를 부르지 않음, 키 id 하나/여럿/없음, 관리 창 하나만, 설정 변경 시 모든 창에 `settings:changed`·메뉴 재구성, 단축키 기록 중 메뉴 단축키 막기.
- 화면(jsdom): 네 페이지의 표시·비활성 상태(Admin 키 없음), 가격표 칸 검증·기본값 버튼, 단축키 기록·겹침 줄·취소, 언어 바꾸면 문구가 바뀜.
- 기존 `styleColors`·`gui-boundary` 테스트가 새 파일에도 통과.

## 10. 문서

- CLAUDE.md 구조 표: `auth.ts`·`userConfig.ts`·`pricing.ts`·`usageLog.ts`·`ipc.ts`·`gui/main/`(costSync·menuLabels·관리 창)·`gui/shared/shortcuts.ts`·`gui/renderer/manage/`·`messages.ts`.
- PRD 고침: `manage-settings.md`(Admin 키 서비스 이름, 동기화 칸 문구, 시스템 키 목록, 음소거는 음성 단계), `side-panel-cost.md`(세션 줄은 추정, 확정 저장 위치 `usage/confirmed.json`, 문구), `shortcuts.md`(음소거 표시 시점, 관리 창 ⌘,).
- roadmap·`probe-results.md`에 "spec 3c-1 사용자 확인" 목록.

## 11. 실제 실행 확인 (사용자)

관리 창 열기·사이드바 기억, 키 바꾸기(가짜 아닌 키체인)·지우기·연결 확인, 시작 창 키 등록, 언어 English 전환(메뉴 포함), 가격표 수정 뒤 새 턴 금액, 단축키 바꾸기·겹침·⌘, 동작, Admin 키 없을 때 비활성 표시.

## 12. 범위 밖

- 음소거 단축키(D20, 음성 단계에서).
- 알려진 한계: 단축키 판정은 `e.code`(자판의 물리 위치, QWERTY 기준) 기준이라 Dvorak·AZERTY 같은 비QWERTY 자판에서는 기록·표시한 글자와 눌러야 하는 키가 다를 수 있다.
- 명령 결과·경고·인격의 말·터미널의 영어(D14).
- 터미널 `/cost`의 확정분 표시: 터미널은 비용 탭이 없고 확정 동기화가 GUI main에 있다. 필요하면 로드맵 후속 메모로.
- 설정 파일 감시(7절).
- 다른 provider 키(로드맵 5-2).
