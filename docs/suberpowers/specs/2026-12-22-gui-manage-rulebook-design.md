# GUI 관리 창 · 하네스 > 룰북 (spec 3c-2a)

3c-2(관리 창 하네스 화면)를 화면 하나씩 일곱 조각으로 나눈 첫 조각이다. 순서: 룰북 → 스킬 → MCP → 훅 → 권한 → 가져오기 → 생성물. 화면 근거는 `docs/gui/screens/manage-harness.md` "룰북", 관리 창 뼈대는 `docs/suberpowers/specs/2026-12-22-gui-manage-settings-design.md`(3c-1). 이 문서의 결정은 모두 사용자가 맡긴 것으로 Claude가 정했다("3c-2a를 네가 쭉 결정해서 구현까지").

## 의도

하네스 전역 룰북(`<앱 설정 폴더>/harness/AGENTS.md`)을 터미널이나 다른 편집기 없이 관리 창에서 고치고, 어떤 프로젝트에서 대화가 어떤 룰북 파일을 어떤 순서로 읽는지 확인한다.

목표: 전역 룰북 편집·미리보기·저장, 프로젝트별 읽는 파일 목록. 비목표: 프로젝트 룰북 편집(그 저장소 파일이라 읽기 전용), 하위 디렉터리 룰북 목록(대화 중 그 디렉터리에 들어갈 때 더해지므로 미리 보일 수 없음), 가져오기 합치기 편집기(가져오기 조각). 반목표: 저장 버튼 한 번에 다른 곳(터미널 `/import`, 다른 편집기)에서 고친 내용을 조용히 덮어씀, 저장 안 한 편집을 화면 이동·창 닫기로 조용히 잃음.

## 화면

```
룰북
 앱 전역 룰북                         [편집 | 미리보기]  [저장]
 ┌──────────────────────────────────────────────────┐
 │ (마크다운 편집칸, 비었으면 자리표시 글)               │
 └──────────────────────────────────────────────────┘
 저장 안 됨 / 저장됨 · 다음 대화부터 적용

 읽는 파일      프로젝트 [claud3 ▾]
  1  앱 전역 룰북                             [열기]
  2  ~/personal/claud3/AGENTS.md              [열기]
  3  ~/personal/claud3/CLAUDE.md              [열기]
 하위 폴더의 룰북은 그 폴더에서 일할 때 더해짐
```

- 3c-1 화면과 같은 면 카드 두 개(편집·읽는 파일). 색은 `--c-*`, 문구는 `messages.ts` ko·en, 짧은 라벨.
- 편집 / 미리보기 토글. 미리보기는 대화 창의 `markdown/Markdown.tsx`.
- 저장: 버튼과 ⌘S(룰북 화면이 보일 때만, 관리 창 안에서. 메뉴·단축키 표와 겹치면 버튼만 두고 그 사실을 보고). 저장 중에는 버튼을 막는다.
- 상태 줄: 고친 뒤 "저장 안 됨", 저장 뒤 "저장됨 · 다음 대화부터 적용"(이미 열린 대화에는 `/clear` 뒤 적용 — 구성은 연결마다 읽는다).
- 읽는 파일: 프로젝트 고르기는 최근 프로젝트(`appState.recentProjects`, 최근순), 기본은 가장 최근. 최근 프로젝트가 없으면 고르기 대신 "최근 프로젝트 없음"과 1번(전역)만. 목록은 대화와 같은 함수(`readRulebookChain`, 이름은 설정 `rulebookNames`, 프로젝트 루트는 `findProjectRoot(프로젝트 경로)`, cwd는 루트)로 만든다. 경로는 홈 아래면 `~` 축약. 전역 룰북 파일이 없거나 비었으면 1번에 "(비어 있음)".
- 열기: 그 파일을 기본 앱으로 연다(main이 방금 돌려준 목록에 든 경로만, 확장자 `.md`만).

## 저장과 충돌

- 읽기는 `{ text, version }`. version은 내용의 sha256(파일이 없으면 빈 글의 것).
- 저장은 `saveRulebook(text, baseVersion, force?)` → `ok`(새 version) · `conflict`(지금 디스크 version이 baseVersion과 다름) · `tooLarge` · `write`(쓰기 실패). 충돌이면 시트 "다른 곳에서 바뀜": 덮어쓰기(force) / 다시 읽기(내 편집 버림) / 취소. 버전 확인과 쓰기는 저장소 잠금 안에서 한 번에.
- 크기 상한 1MB(UTF-8 바이트). 넘으면 저장하지 않고 `tooLarge`.
- 빈 글 저장 허용(룰북 비우기).

## 저장 안 한 편집

- 관리 창 안에서 다른 항목으로 갈 때 고친 것이 있으면 시트: 저장 / 버리기 / 취소. 저장이 실패하거나 충돌이면 옮기지 않는다.
- 관리 창을 닫을 때(창 닫기·⌘W): 화면이 main에 dirty 여부를 알리고(`setManageDirty`), dirty면 main이 닫기를 막고 화면에 `manage:closeRequested`를 보낸다. 화면이 같은 시트를 보이고 저장·버리기 뒤 `closeManage()`로 닫는다. 앱 종료(⌘Q)도 같은 경로. 화면이 응답하지 않는 경우(다시 불러오기 중 등)는 막지 않는다.
- 다른 창의 "키 등록" 같은 `manage:navigate`가 와도 같은 시트를 거친다.

## 계약(IPC)

`AppApi`에 더한다(인자는 `ipcArgs`로 좁힘, 관리 창에서 온 호출만 받음):

- `readRulebook(): Promise<RulebookDoc>` — `{ text, version }`, 읽기 실패면 `{ error: "read" }`.
- `saveRulebook(text, baseVersion, force): Promise<RulebookSaveResult>`.
- `rulebookFiles(projectPath?): Promise<RulebookFiles>` — `{ projects: { path, label }[], selected?: string, files: { path, display, kind: "global" | "project", empty: boolean }[] }`. projectPath는 최근 프로젝트 목록에 든 것만, 아니면 가장 최근.
- `openRulebookFile(path): Promise<boolean>` — 마지막 `rulebookFiles` 결과에 든 경로만.
- `setManageDirty(dirty)`, `closeManage()`, 메시지 `manage:closeRequested`.

main 쪽 로직은 Electron을 모르는 파일(`src/gui/main/rulebookPage.ts` 등)에 두고 테스트한다. 저장소는 `HarnessStore`에 version 확인 쓰기(`writeRulebookIf(text, baseVersion, force)`)를 더한다.

## 오류

| 경우 | 화면 |
|---|---|
| 읽기 실패 | 편집칸 대신 "룰북을 읽지 못함" + 다시 시도 |
| 저장 실패 | 상태 줄 "저장 실패", 편집 유지 |
| 너무 큼 | "1MB 넘음 · 저장 안 함" |
| 읽는 파일 목록 실패 | 목록 자리에 "목록을 읽지 못함" |
| 열기 실패 | 그 줄 옆 "열지 못함" |

오류는 코드 값으로 넘기고 화면이 사전에서 고른다(3c-1과 같음).

## 문서

CLAUDE.md 구조 표(바뀐 파일 행), `probe-results.md`에 "spec 3c-2a 사용자 확인"(편집·저장·충돌 시트·닫기 막기·⌘S·열기), PRD `manage-harness.md` 룰북 줄에 이 spec 링크.
