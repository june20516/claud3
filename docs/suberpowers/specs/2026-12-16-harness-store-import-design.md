# 하네스 저장소와 가져오기 설계 (spec 2/3)

로드맵 1단계(GUI)의 두 번째 spec이다. 순서는 (1) 경계와 하네스 코어(`2026-12-15-harness-boundary-design.md`, 완료) → (2) 하네스 저장소와 가져오기(이 문서) → (3) GUI다. 결정의 근거는 `docs/architecture/layers.md`(결정 절)와 화면 PRD `docs/gui/screens/manage-harness.md`다. 이 문서가 PRD와 다르면 이 문서를 따른다(PRD는 이 문서와 같은 commit에서 맞췄다).

## 1. 목적

spec 1까지 앱은 SDK 실행기의 `settingSources: ["user", "project", "local"]`로 `~/.claude`의 설정을 그대로 읽는다. 이 spec은 하네스 설정을 앱의 것으로 옮긴다: 앱 설정 폴더의 `harness/`에 공통 형식으로 두고, 하네스가 직접 읽어 실행기에 넣는다. 다른 CLI의 설정은 가져오기로만 받는다.

### 성공 기준

- SDK 실행기가 `settingSources: []`로 돈다. `~/.claude`를 읽는 곳은 가져오기 어댑터(읽기 전용)와 SDK 세션 옮기기뿐이다.
- 가져오기를 마친 뒤의 대화가 지금처럼 동작한다: 룰북, 사용자 훅(언어 규칙 훅 포함), 플러그인 훅·스킬·MCP, 권한 규칙이 적용된다.
- 사용자 훅을 하네스가 직접 실행한다(Claude Code 훅 규약). 인격 런타임과 같은 훅 지점·분배기를 지난다.
- 권한은 하네스 규칙(allow·ask·deny)과 권한 모드로 하네스가 판단한다. "항상 허용"이 하네스 규칙으로 저장되고, 버튼 문구가 실제 저장되는 범위와 같다.
- 처음 여는 프로젝트에서 신뢰와 전역 기본 권한 적용을 묻고, 답을 프로젝트별로 기억한다.
- 주요 CLI(Claude Code, Codex, Gemini CLI, Pi, OpenCode, Cursor, Copilot CLI, 공통 위치)를 감지하고, 룰북·스킬은 모두에서, MCP·훅·권한 규칙은 Claude Code에서 가져온다.
- Claude Code CLI 세션을 골라 하네스 기록으로 들여온다.
- 터미널판에서 위 흐름을 모두 쓸 수 있다(`/import`, 질문 창, `/permissions`, `/trust`). GUI는 spec 3에서 같은 코어 위에 화면만 그린다.

### 이 spec에 넣지 않는 것

- GUI 화면(관리 창, 가져오기 화면, 직접 합치기 편집기, 처음 여는 프로젝트 시트): spec 3.
- Claude Code 밖 CLI의 MCP·훅·권한 규칙 가져오기: 어댑터 계약에 자리만 있다(4절).
- 슬래시 명령, 서브에이전트 정의, 플러그인의 명령·에이전트·LSP: 저장 항목으로 두지 않는다.
- 생성물 목록(`harness/artifacts.json`): GUI와 함께 spec 3.
- 하네스 기록을 Claude Code 대화 기록 형식으로 내보내기: 만들지 않는다(6절 `transcript_path`).
- 자체 루프, 다른 provider: 로드맵 5단계.

### 결정 사항 요약

| 항목 | 결정 | 근거 |
|---|---|---|
| 터미널판 흐름 | 질문 창과 `/import`·`/permissions`·`/trust` 명령으로 GUI 전에도 쓸 수 있게 | 2026-12-16 대화 |
| 사용자 훅 실행 | 하네스가 직접 실행. SDK `settings`에 맡기지 않는다 | layers.md "훅 지점", 로드맵 5-3 "SDK 훅에 기대지 않는다" |
| 플러그인 | 통째로 가져오지 않고 폴더를 `harness/vendor/`에 복사. 그 안의 훅·스킬·MCP를 가져온다 | `~/.claude`를 실시간 참조하지 않기 |
| 권한 규칙 | Claude Code `도구(지정)` 문자열, allow·ask·deny, 엄격한 쪽이 이김 | 업계 수렴(Claude Code·Codex·Gemini·Copilot CLI·OpenCode 조사) |
| 항상 허용 | Claude Code 제안 모양(명령 접두어, 폴더, 도메인, 도구) | 같은 판단 코드로 가져온 규칙과 함께 처리 |
| bypass 모드 | Claude Code와 같은 의미로 둔다 | 가져오기에서 `defaultMode: bypassPermissions`를 그대로 옮김 |
| 첫 실행 | 하네스가 비었고 TTY면 `/import`를 먼저 띄움 | |
| 감지 | 주요 CLI 전부. 가져오기는 룰북·스킬 전부, MCP·훅·권한은 Claude Code만 | |
| 룰북 합치기 | 첫 소스는 그대로, 둘째부터 모델이 합친 초안을 사용자가 확인 | 같은 지시 중복·충돌 방지 |
| 스킬 전달 | 하네스 도구 `use_skill`. SDK 내장 `Skill` 끔 | 실행기와 상관없이 같은 방식 |
| `transcript_path` | 실행기가 자기 기록을 가질 때만. 하네스 기록은 `harness_transcript_path`로 | Claude Code 대화 기록 형식은 공개 규약이 아니다 |

## 2. 저장소

앱 설정 폴더(지금은 `~/.config/claud3`, `CLAUD3_CONFIG_DIR`로 변경) 아래:

```
harness/
  AGENTS.md                    전역 룰북
  rules/                       전역 룰북이 `@경로`로 부르는 파일(가져온 것)
  imports/<소스 id>.md          소스별 마지막으로 가져온 룰북 원문(합치기 기준)
  imports/<소스 id>.permissions.json  소스별 마지막으로 가져온 권한 규칙·모드(앱 지문 기준)와 그 가져오기가 새로 더한 규칙(정리 기준)
  skills/<이름>/SKILL.md         스킬(가져온 것, 직접 만든 것)
  mcp.json                     { "mcpServers": { "<이름>": { … } } }
  hooks.json                   { "hooks": { "<이벤트>": [ { "matcher": "…", "hooks": [ { "type": "command", "command": "…", "timeout": 60 } ] } ] } }
  permissions.json             { "allow": [], "ask": [], "deny": [], "newProjects": "ask" | "apply" }
  sources.json                 항목별 출처
  vendor/<플러그인>@<버전>/       플러그인 복사본
  plugin-data/<플러그인>/         플러그인 데이터 폴더(`${CLAUDE_PLUGIN_DATA}`)
projects/<projectKey>.json     { "trusted": true|false|null, "applyGlobal": true|false|null, "permissions": { "allow": [], "ask": [], "deny": [] } }
```

- `mcp.json`·`hooks.json`은 Claude Code 설정의 같은 부분과 모양이 같다.
- `projectKey`는 세션 기록의 키(`src/harness/record/types.ts`, 영숫자가 아닌 글자를 `-`로) 뒤에 `-<프로젝트 루트 절대 경로의 sha256 앞 8자>`를 붙인 것이다(`projectSettingsKey`). 세션 기록 키만 쓰면 `/a/b-c`와 `/a/b/c`가 같은 파일을 써서 신뢰·규칙이 섞이기 때문이다(R98). 세션 기록의 키는 그대로 둔다. 프로젝트 폴더에는 쓰지 않는다.
- `sources.json` 항목: `{ kind, name, source, sourcePath, importedFingerprint, appFingerprint, disabled?, ignored? }`. `kind`는 `rulebook | skill | mcp | hook | permission | plugin`. 켜기·끄기는 `disabled`로 하고 파일을 지우지 않는다. `ignored`는 "다시 묻지 않기"다. 직접 만든 항목은 `source: "app"`이다.
- 훅 항목의 이름은 `<이벤트>/<matcher>/<명령 앞 40자>`로 만든다(항목을 가리키기 위한 이름이고 화면에 보인다).
- 같은 이벤트에서 그 이름이 겹치는 그룹은 모두 `<이름>#<그룹 내용 지문 앞 6자>`로 짓는다(위치와 무관). 가져와서 `hooks.json`에 쓴 그룹에는 선택 필드 `name`에 기록 이름을 담는다. 가져온 그룹(`name` 있음)과 직접 쓴 그룹(`name` 없음)은 이름 공간을 나눈다: 가져오기의 기록 찾기는 `name`이 있는 그룹만 보고, 직접 쓴 그룹은 그들끼리만 같은 규칙으로 짓고, 지은 이름이 같은 이벤트의 `name`과 겹쳐도 피하지 않는다. 구성 해석의 끄기는 이렇게 정한 이름(`name`, 없으면 지은 이름)으로 맞추되 출처를 나눈다: `name`이 있는 그룹은 그 이름을 기록으로 가진 가져오기 소스 기록(`source`가 `app`이 아님)의 `disabled`만, `name`이 없는 그룹은 `source: "app"` 기록의 `disabled`만 본다. 그래서 사용자가 끈 그룹과 기본 이름이 같은 훅을 가져와도 끄기가 옮겨 가지 않는다.
- 읽기: 파일이 없으면 빈 값. JSON이 깨졌거나 검증에 실패하면 그 파일만 빈 것으로 보고 경고를 한 번 낸다. 파일은 그 자리에 둔다(손으로 고치게).
- 쓰기: `<파일>.tmp-<임의>`에 쓰고 rename한다. 실패하면 tmp를 지운다(spec 1 보류 Minor 해결). 같은 파일을 여러 창이 쓰므로 `src/harness/fileLock.ts`로 잠근다.

## 3. 구성 해석

연결할 때마다(시작, `/clear`, `/resume`, 재연결) `resolveHarnessConfig(cwd)`가 파일을 다시 읽어 `RunnerConfig`를 채운다. 캐시하지 않는다.

| 구성 | 넣는 것(순서대로) |
|---|---|
| 룰북 → `systemAppend` | 전역 `harness/AGENTS.md` → 프로젝트 루트부터 cwd까지 디렉터리마다 룰북 파일 |
| 스킬 → `use_skill` 목록 | `harness/skills` → 플러그인 복사본의 스킬 → (신뢰) 프로젝트 `.agents/skills`, `.claude/skills` |
| MCP → `mcpServers` | `harness/mcp.json` → 플러그인 복사본의 MCP → (신뢰) 프로젝트 `.mcp.json` |
| 훅 → 훅 분배기 | `harness/hooks.json` → 플러그인 복사본의 훅 → (신뢰) 프로젝트 `.claude/settings.json`·`.claude/settings.local.json`의 `hooks` |
| 권한 규칙 | (`applyGlobal`이면) `harness/permissions.json` → `projects/<key>.json`의 규칙 → (신뢰) 프로젝트 `.claude/settings.json`·`.claude/settings.local.json`의 `permissions` |

- 프로젝트 루트는 cwd에서 위로 올라가 처음 만나는 git 루트, 없으면 cwd다.
- 룰북 파일 이름은 앱 설정 `rulebookNames`(기본 `["AGENTS.md", "CLAUDE.md"]`)로 고른다. 같은 디렉터리에 둘 다 있으면 목록 순서로 둘 다 넣는다. `CLAUDE.md`가 목록에 있으면 디렉터리마다 `.claude/CLAUDE.md`도 본다(Claude Code와 같은 위치).
- 룰북의 `@경로`는 그 파일 기준 상대 경로(`~/`, 절대 경로 포함)로 펼친다. 깊이 5까지, 코드 블록 안은 펼치지 않는다. 없는 파일은 그대로 둔다.
- 하위 디렉터리 룰북: 도구 입력의 경로(Read·Edit·Write·NotebookEdit의 파일, Grep·Glob의 경로)가 처음 들어간 cwd 아래 디렉터리에 룰북이 있으면, 그 디렉터리부터 cwd까지 아직 넣지 않은 파일을 `PostToolUse`의 `additionalContext`로 더한다. 세션마다 넣은 디렉터리를 기억하고 `/clear`·압축 뒤에 비운다.
- 이름이 같은 항목은 앞 출처가 이긴다(스킬·MCP 서버 이름). 진 항목은 경고 한 줄.
- 프로젝트 쪽 설정 파일은 신뢰한 프로젝트에서만 읽는다. 룰북은 신뢰와 상관없이 읽는다.
- `disabled` 항목은 넣지 않는다.

## 4. 가져오기

### 소스 어댑터 계약

```ts
interface ImportSource {
  readonly id: string;                         // "claude-code", "codex", …
  readonly label: string;                      // 화면 이름
  detect(): Promise<DetectResult>;             // { installed, configDir?, note? }
  listItems(): Promise<SourceItem[]>;          // 가져올 수 있는 항목과 못 하는 항목
  readItem(itemId: string): Promise<ImportPayload>;
}

interface SourceItem {
  id: string;                                  // 소스 안에서 안정된 id
  kind: "rulebook" | "skill" | "mcp" | "hook" | "permission" | "plugin" | "session";
  name: string;
  fingerprint: string;                         // sha256
  importable: boolean;                         // false면 reason
  reason?: string;                             // "아직 가져올 수 없음" 등
}
```

- 어댑터는 읽기만 한다. 소스 파일에 쓰지 않는다.
- 지문: 파일은 내용의 sha256, 스킬은 폴더 안 파일(상대 경로 + 내용) 전체, 플러그인은 `<이름>@<버전>`, MCP·훅·권한 규칙은 정렬한 JSON의 sha256.
- 어댑터 등록은 목록 하나(`src/harness/import/sources/index.ts`)다. 새 소스는 파일 하나를 더한다.

### 소스와 가져오는 것

| 소스 | 감지 | 룰북 | 스킬 | MCP | 훅 | 권한 규칙 |
|---|---|---|---|---|---|---|
| Claude Code | `~/.claude` | `CLAUDE.md` | `skills/`, 켜진 플러그인 | 사용자 MCP(`~/.claude.json` 최상위 `mcpServers`), 켜진 플러그인 | `settings.json`, 켜진 플러그인 | `settings.json`의 `permissions` |
| 그 밖 | 아래 표 | 가져옴 | 가져옴 | 감지만 | 감지만 | 감지만 |

CLI별 경로(공식 문서로 확인, 2026-12-16):

| 소스 | 감지(설정 폴더) | 전역 룰북 | 전역 스킬 |
|---|---|---|---|
| Claude Code | `~/.claude` | `CLAUDE.md` | `skills/` |
| Codex | `$CODEX_HOME`, 없으면 `~/.codex` | `AGENTS.override.md`가 있으면 그것, 없으면 `AGENTS.md` | 공통 위치(`~/.agents/skills`)를 읽는다. 따로 없음 |
| Gemini CLI | `$GEMINI_CLI_HOME/.gemini`, 없으면 `~/.gemini` | `settings.json`의 `context.fileName`(문자열·배열), 없으면 `GEMINI.md` | `skills/` |
| Pi | `$PI_CODING_AGENT_DIR`, 없으면 `~/.pi/agent` | `AGENTS.override.md`·`AGENTS.md`·`AGENTS.MD`·`CLAUDE.md`·`CLAUDE.MD` 중 처음 있는 것 | `skills/` |
| OpenCode | `~/.config/opencode` | `AGENTS.md` | `skills/` |
| Cursor | `~/.cursor` | `rules`(파일이면 그 파일, 폴더면 안의 `.md`·`.mdc`). 앱 설정의 User rules는 파일이 아니라 읽을 수 없다는 안내 | `skills/` |
| Copilot CLI | `$COPILOT_HOME`, 없으면 `~/.copilot` | `copilot-instructions.md` | `skills/` |
| 공통 위치 | `~/.agents/skills` | — | 폴더 그대로 |

- 출처: Codex `learn.chatgpt.com/docs/agent-configuration/agents-md`·`/docs/build-skills`, Gemini `geminicli.com/docs/cli/gemini-md/`·`/docs/cli/skills/`, Pi `github.com/earendil-works/pi-mono`(`packages/coding-agent/docs/configuration.md`·`skills.md`), OpenCode `opencode.ai/docs/rules/`·`/docs/skills/`, Copilot CLI `docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/`.
- Cursor 문서는 조사 때 cursor.com 주소가 다른 도메인으로 넘어가 직접 확인하지 못했다. 구현 때 실제 설치 폴더로 다시 확인하고, 다르면 이 표를 고친다.
- 여러 도구가 함께 읽는 `~/.agents/skills`는 "공통 위치" 소스 하나로만 다룬다. 다른 소스에는 넣지 않는다(같은 스킬이 두 번 보이지 않게).
- 확인하지 못한 것(Codex 전용 스킬 폴더, Gemini가 `AGENTS.md`를 기본으로 읽는지, Pi 디렉터리 간 순서)은 전역 룰북·스킬만 가져오는 이 spec에 영향이 없다.

- "감지만"인 항목은 목록에 `importable: false`, "아직 가져올 수 없음"으로 보인다. 같은 어댑터 파일에 변환을 더하면 가져올 수 있게 된다.

### Claude Code 어댑터 세부

- 켜진 플러그인: `settings.json`의 `enabledPlugins`에서 켜진 것만. 위치는 `~/.claude/plugins/installed_plugins.json`(없으면 `plugins/cache/<마켓>/<이름>/<버전>/`)에서 찾는다.
- 플러그인을 가져오면:
  1. 폴더를 `harness/vendor/<이름>@<버전>/`에 복사한다.
  2. 그 안의 훅(`hooks/hooks.json` 또는 `.claude-plugin/plugin.json`의 `hooks`), `skills/`, MCP(`.mcp.json` 또는 `plugin.json`의 `mcpServers`)를 항목으로 등록한다. 명령·에이전트·LSP 같은 나머지는 등록하지 않는다(복사본에는 남는다). 훅·MCP의 `${CLAUDE_PLUGIN_ROOT}`는 복사본 경로로, `${CLAUDE_PLUGIN_DATA}`는 `harness/plugin-data/<이름>/`로 바꿔 저장한다.
  3. 같은 플러그인의 새 버전을 가져오면 새 폴더에 복사하고 항목을 새 경로로 바꾼다. 어떤 항목도 가리키지 않게 된 옛 복사본은 그때 지운다.
- 사용자 훅의 명령은 바꾸지 않는다(명령 안의 파일 경로를 안전하게 알아낼 수 없다). 복사하는 것은 플러그인 폴더뿐이다.
- `command` 밖의 훅 종류(`http`·`mcp_tool`·`prompt`·`agent`)와 `shell: "powershell"` 항목은 `importable: false`, "지원하지 않는 훅 종류"로 둔다.
- `permissions.defaultMode`는 앱 설정의 기본 권한 모드로 옮긴다(`bypassPermissions` → `bypass`). `additionalDirectories`는 가져오지 않는다.
- 프로젝트별 `.claude/settings.local.json`·`.claude/settings.json`은 가져오지 않는다. 신뢰한 프로젝트에서 3절대로 읽는다. `~/.claude.json`의 `projects.<경로>.mcpServers`(Claude Code local 범위 MCP)도 가져오지 않는다.

### 항목 상태

`sources.json`의 기록과 소스·앱의 현재 지문으로 정한다.

| 상태 | 조건 |
|---|---|
| 새로 생김 | 기록 없음 |
| 소스에서 바뀜 | 소스 지문 ≠ `importedFingerprint`, 앱 지문 = `importedFingerprint` |
| 앱에서 고침 | 소스 지문 = `importedFingerprint`, 앱 지문 ≠ (가져오기 대상 아님, 표시만) |
| 둘 다 바뀜 | 소스·앱 지문 모두 `importedFingerprint`와 다름 |
| 소스에서 사라짐 | 기록 있음, 소스 목록에 없음 |
| 같음 | 나머지 |

- `ignored`(다시 묻지 않기)는 그때의 소스 지문을 함께 저장한다. 소스 지문이 그 값과 같은 동안은 묻지 않고, 소스가 다시 바뀌면 `ignored`를 풀고 "소스에서 바뀜"으로 묻는다.
- 룰북은 여러 소스를 합친 파일이라 앱 지문으로 판정하지 않는다. 소스 원문과 `imports/<소스>.md`만 비교해 "새로 생김 / 소스에서 바뀜 / 같음"으로 정한다.

### 룰북 합치기

- 앱 룰북(`harness/AGENTS.md`)이 비어 있으면 소스 룰북을 그대로 넣는다.
- 비어 있지 않으면 `ModelClient`로 합친 초안을 만든다. 입력: 지금 `AGENTS.md`, 새 소스 원문(소스에서 바뀜이면 `imports/<소스>.md`와의 diff). 출력(구조화): `duplicates`(이미 있어 넣지 않을 줄), `additions`(더할 줄), `conflicts`(`{ existing, incoming }`), `toolSpecific`(그 도구에서만 뜻이 있는 줄, 표시만).
- 질문 창: 더할 줄 묶음 "더하기 / 건너뛰기", 충돌마다 "기존 유지 / 새것으로". 결과를 `AGENTS.md` 끝에 더하거나 해당 줄을 바꾼다. 사용자가 끝내면 `imports/<소스>.md`를 새 원문으로 바꾼다.
- 모델 호출이 실패하거나 키가 없으면 "그대로 덧붙이기 / 건너뛰기"를 묻는다.
- 구역 표시(`<!-- imported -->`)는 쓰지 않는다. 사용자가 `AGENTS.md`를 자유롭게 고친다.
- 참조된 `@경로` 파일은 `harness/rules/`에 복사하고 룰북 안의 경로를 바꾼다.

### `/import` 흐름 (터미널)

1. 소스별 요약: "Claude Code: 새로 생김 12 · 바뀜 2 · 가져올 수 없음 3".
2. "모두 가져오기 / 항목별로 고르기 / 건너뛰기".
3. 항목별: "가져오기 / 건너뛰기 / 다시 묻지 않기". 둘 다 바뀜이면 diff 요약 뒤 "내 것 유지 / 소스 것으로". 사라짐이면 "앱 쪽 항목 지우기 / 그대로 두기".
   - diff 요약은 앱 쪽과 소스 쪽을 나란히 보인다: MCP·훅은 명령, 권한은 규칙 차이(소스에만·앱에만·앱에서 빠짐)와 기본 모드, 스킬·플러그인은 내용이 다른 파일·한쪽에만 있는 파일·파일 수, 룰북은 줄 수. 목록은 5개, 값은 120자에서 자른다(R81).
4. 훅과 MCP는 실행되는 항목이라 "모두 가져오기"에서도 목록(이벤트·명령 / 서버·명령)을 보이고 한 번 더 확인한다.
5. 끝나면 결과 한 줄("가져옴 14 · 건너뜀 2 · 실패 1: <이유>"). 다음 연결부터 적용된다는 안내. 지금 세션은 `/clear`로 다시 연결할 때 적용된다.
   - 소스에서 사라져 앱 쪽 항목을 지운 것은 "가져옴"으로 세지 않고, 지운 것이 있을 때만 줄 끝에 " · 지움 N"을 붙인다(예: "가져옴 2 · 건너뜀 1 · 실패 0 · 지움 1", R80).

- `/import sessions`: 4절 끝의 세션 가져오기.
- 언제 확인하는가: 첫 실행(하네스의 룰북·스킬·MCP·훅이 모두 비었고 `sources.json`이 없음)이고 stdin·stdout이 TTY면 첫 연결 전에 `/import` 흐름을 연다. 그래서 첫 대화부터 가져온 설정이 적용된다. 시작 순서는 `/import`(첫 실행만) → 처음 여는 프로젝트 질문(5절) → 연결이다. 값 없는 `--resume`의 세션 고르기는 지금처럼 연결 뒤 시작 명령으로 돈다. 건너뛰면 안내 줄 "하네스가 비어 있습니다 — `/import`로 가져올 수 있습니다"를 한 번. 그 밖의 시작에서는 백그라운드로 확인하고 바뀐 것이 있으면 안내 줄 "가져올 설정 N개가 바뀌었습니다 — `/import`". 파일 감시는 하지 않는다.

### CLI 세션 가져오기

- 대상: `~/.claude/projects/<cwd 키>/*.jsonl` 중 `entrypoint`가 `cli`인 세션.
- `/import sessions`: 최신순 목록(제목·시간·이미 들여옴 표시)에서 여러 개 고른다. 변환은 spec 1의 옮기기(`src/harness/record/migrate.ts`)를 쓴다. 이미 들여온 세션을 다시 고르면 그 뒤에 생긴 줄만 이어 붙인다.
- 들여온 세션의 실행기 상태는 SDK 세션 id다. 이어가기는 옮긴 SDK 세션과 같다.

## 5. 권한

### 규칙 문법

`도구` 또는 `도구(지정)`. Claude Code 권한 규칙 형식을 기준으로 하되 판단 코드는 하네스가 가진다.

| 도구 | 지정 | 맞는 경우 |
|---|---|---|
| Bash | `npm test *` 또는 `npm test:*`(같은 뜻) | 접두어. 끝의 ` *`는 인자 없는 명령 자체와도 맞는다. 공백이 규칙의 일부라 `ls *`는 `lsof`와 맞지 않는다 |
| Bash | `*`가 가운데 있는 패턴 | `*`는 공백을 포함한 모든 글자와 맞는다 |
| Bash | 와일드카드 없음 | 정확히 같을 때 |
| Read | 경로 패턴 | Read·Grep·Glob. Read deny는 같은 경로의 편집 도구도 막는다 |
| Edit | 경로 패턴 | Edit·Write·NotebookEdit(편집 도구 전부) |
| WebFetch | `domain:x.com`, `domain:*.x.com`(하위 도메인, `x.com` 자체는 아님), `domain:*` | 요청 URL의 호스트 |
| MCP | `mcp__<서버>`, `mcp__<서버>__*`, `mcp__<서버>__<도구>` | 서버 전체 또는 도구 하나. allow에는 지정을 붙이지 않는다 |
| 그 밖 | 도구 이름만 | 도구 전체 |

- Bash 복합 명령: `&&`·`||`·`;`·`|`·`|&`·`&`·줄바꿈으로 나눈다. deny·ask는 하위 명령 하나라도 맞으면 적용한다. allow는 모든 하위 명령이 allow 규칙에 맞아야 한다. 맞지 않는 하위 명령이 있으면 6단계로 넘긴다(읽기 전용 명령의 자동 허용은 실행기 몫). 나눌 수 없는 명령(`npm test &&`처럼 끝이 빈 것)은 allow 규칙으로 허용하지 않는다.
- 맞춰 보기 전에 벗기는 래퍼: `timeout`·`time`·`nice`·`nohup`·`stdbuf`·`command`·`builtin`·`noglob`, 플래그 없는 `xargs`, 앞쪽 환경 변수 대입. `npx`·`docker exec` 등은 벗기지 않는다. Bash 규칙은 보안 경계가 아니다(`sh -c '…'`처럼 피할 수 있다). 문구에서 그렇다고 약속하지 않는다.
- 경로 패턴(gitignore 문법): `//경로`는 절대 경로, `~/경로`는 홈 기준, `/경로`와 `경로`·`./경로`는 프로젝트 루트 기준. 슬래시 없는 이름(`.env`)은 어느 깊이와도 맞는다. deny·ask의 상대 패턴(`secrets/**`)은 어느 깊이의 같은 폴더와도 맞고, allow의 상대 패턴은 프로젝트 루트에 고정한다(Claude Code와 같음).
- Claude Code 사용자 설정을 가져올 때 `/경로`(그쪽에서는 `~/.claude/` 기준)는 `~/.claude/경로`로 바꿔 저장한다.
- 플러그인 MCP 서버는 Claude Code와 같은 이름(`plugin_<플러그인>_<서버>`)으로 등록해, 가져온 `mcp__plugin_…` 규칙이 그대로 맞게 한다. 서버 이름의 `.`·공백은 `_`로 바꾼다.
- 출처: `code.claude.com/docs/en/permissions`(2026-12-16 확인).

- 해석하지 못하는 규칙은 적용하지 않는다. `/permissions` 목록에 "해석 못함"으로 표시하고 연결 때 경고를 한 번 낸다.

### 판단 순서

도구 호출마다 아래 순서로 보고, 먼저 결론이 나는 단계에서 멈춘다. 규칙은 3절의 세 출처를 모두 모은 것이다.

| 순서 | 단계 | 결과 |
|---|---|---|
| 1 | 하네스 고정 규칙 | 계획 모드면 편집 도구·Bash 거절(spec 1 6절). 하네스 도구는 허용 |
| 2 | `PreToolUse` 훅(사용자 훅·인격) | 막으면 거절. `permissionDecision: "deny"`도 거절. `"allow"`는 3단계 deny와 4단계 ask 규칙을 넘지 못한다(Claude Code처럼 ask 규칙이 맞으면 훅이 허용해도 카드로 묻는다, R94). 나머지 단계는 건너뛴다. `"ask"`는 8단계로. 훅이 `updatedInput`으로 입력을 바꾸면 바뀐 입력으로 3단계 deny 규칙만 다시 보고, 맞으면 거절한다(R97) |
| 3 | deny 규칙 | 거절 |
| 4 | ask 규칙 | 8단계로(권한 모드와 상관없이) |
| 5 | allow 규칙 | 허용 |
| 6 | 권한 모드 | `bypass`: 허용. `acceptEdits`: 프로젝트 안 편집 도구 허용. `auto`: 실행기 분류기. `default`·나머지: 7단계로 |
| 7 | `PermissionRequest` 훅 | 허용·거절을 내면 그대로. 허용에 `updatedInput`이 있으면 그 입력으로 실행한다(바뀐 입력이 deny 규칙에 맞으면 거절, R95·R97). 규칙으로 저장하지 않는다 |
| 8 | 권한 카드 | 사용자가 고름. "항상 허용"이면 allow 규칙으로 저장 |

- `bypass` 모드: Claude Code `bypassPermissions`와 같다. deny 규칙·ask 규칙·훅은 지키고, 나머지는 묻지 않고 허용한다. `Shift+Tab` 순환에 넣지 않는다. `--permission-mode bypass`, 앱 설정 기본 모드, `/mode bypass`로만 켠다. 상태 줄에 표시한다.
- 실행기 연결(SDK): SDK는 `auto`에서 분류기를 `canUseTool`보다 먼저 돌리고, 읽기 전용 호출은 `canUseTool`을 부르지 않는다(probe-results 경계 probe Step 2). 그래서 1~5단계는 하네스의 `PreToolUse` 처리기에서 판단해 `permissionDecision`으로 돌려주고, 6단계는 모드에 따라 SDK에 맡기며(`auto`·`acceptEdits`), 7·8단계는 `canUseTool`에서 한다. `bypass`는 SDK `default`로 돌리고 6단계를 하네스가 `PreToolUse`에서 허용으로 처리한다.

### 항상 허용

| 도구 | 저장하는 규칙 | 카드 문구 |
|---|---|---|
| Bash(단일 명령) | `Bash(<접두어> *)`. 접두어는 첫 단어, 하위 명령이 있는 도구(`git`·`npm`·`pnpm`·`yarn`·`bun`·`npx`·`docker`·`kubectl`·`cargo`·`go`·`gh`)는 둘째 단어까지 | "`<접두어>`로 시작하는 명령" |
| Bash(복합 명령) | 하위 명령마다 위 규칙, 아직 allow에 없는 것만, 최대 5개. 6개 이상이면 "항상 허용"을 보이지 않는다 | "`git add`, `git commit`으로 시작하는 명령" |
| Edit·Write·NotebookEdit | 프로젝트 안이면 `Edit(<폴더>/**)`(프로젝트 루트 기준), 밖이면 `Edit(//<절대 경로>)` | "`<폴더>/` 아래 파일 편집" / "이 파일 편집" |
| WebFetch | `WebFetch(domain:<호스트>)` | "`<호스트>`에서 가져오기" |
| MCP 도구, 그 밖 | 도구 이름 | "이 도구 전부" |

- 저장 위치: 이 프로젝트의 `applyGlobal`이 참이면 전역 규칙, 거짓이면 이 프로젝트 규칙. 문구 앞에 "모든 프로젝트에서" / "이 프로젝트에서".
- spec 1의 "세션 동안만 기억"은 없어진다. 저장에 실패한 규칙만 그 세션 동안 기억해 `/clear`·재연결 뒤에도 허용한다. 저장에 성공한 규칙은 저장소에서만 읽으므로 `/permissions rm`·`global off`·`/trust off` 뒤 `/clear`하면 빠진다(R93, R51 정정).

### 처음 여는 프로젝트

- `projects/<key>.json`의 `trusted`가 `null`(없음)이고 TTY면 연결 전에 질문 창으로 묻는다.
  1. "이 프로젝트의 설정(MCP·훅·스킬·권한 규칙)을 읽을까요?" 읽을 파일 목록을 보인다. (신뢰 / 신뢰하지 않음)
  2. `newProjects`가 `ask`이고 `applyGlobal`이 `null`이면: "전역 기본 권한 규칙(N개)을 이 프로젝트에 적용할까요?" (적용 / 적용하지 않음). `apply`면 묻지 않고 적용.
- TTY가 아니면 묻지 않는다: 신뢰하지 않음, 전역 기본 적용으로 이번만 연다. 값은 `null`로 남겨 다음 TTY 실행에서 묻는다.
- 읽을 프로젝트 설정 파일이 하나도 없으면 1번은 묻지 않고 `trusted: false`로 둔다(파일이 생기면 그때 묻도록 `null`로 되돌리지 않는다. `/trust`로 바꾼다).

### 터미널 명령

- `/permissions`: 지금 적용되는 규칙을 출처(전역 / 이 프로젝트 / 저장소)·종류별 번호 목록으로. `/permissions rm <번호>`(저장소 규칙은 지울 수 없다는 문구), `/permissions global on|off`, `/permissions new-projects ask|apply`. 저장소 규칙을 읽느라 구성을 해석할 때 나는 경고는 세션 연결과 같은 거르기(같은 문구는 한 번)를 거친다(R99).
- `/trust`: 지금 값과 읽는 파일 목록. `/trust on|off`. 바꾸면 다음 연결부터 적용(`/clear` 안내).
- `/mode`: `bypass`를 받는다.

## 6. 사용자 훅 실행

- `src/harness/userHooks.ts`가 3절에서 모은 훅을 하네스 훅 분배기에 처리기로 등록한다. 인격 런타임 처리기와 같은 분배기를 지난다(등록 순서: 사용자 훅 → 인격).
- 하네스 훅 지점에 `Notification`·`PermissionRequest`·`StopFailure`를 더한다. `Notification`은 권한 카드·질문 창을 띄울 때(`permission_prompt`)와 턴이 끝나 입력을 기다릴 때(`idle_prompt`), `PermissionRequest`는 판단 순서 7단계, `StopFailure`는 턴이 오류로 끝날 때 하네스가 부른다.
- 실행: `type: "command"`만. `sh -c <명령>`, cwd는 세션 cwd. matcher는 도구 이름 정규식(빈 값·`*`는 전부)이다. `SessionStart`는 `source`, `SessionEnd`는 `reason`, `PreCompact`는 `trigger`, `Notification`은 `notification_type`에 맞춘다. 그 밖의 도구 없는 이벤트는 matcher를 보지 않는다. 맞는 훅은 병렬로 실행하고 결과를 합친다.
- 환경 변수: 하네스 프로세스 환경 + `CLAUDE_PROJECT_DIR`(프로젝트 루트). 플러그인 훅은 `CLAUDE_PLUGIN_ROOT`·`CLAUDE_PLUGIN_DATA`도.
- 입력(stdin JSON): 공통 `session_id`(하네스 세션 id), `transcript_path`, `harness_transcript_path`, `cwd`, `permission_mode`(Claude Code 값으로: `bypass` → `bypassPermissions`), `hook_event_name`. 서브에이전트 안이면 `agent_id`·`agent_type`. 이벤트별 필드는 Claude Code와 같은 이름이다.

  | 이벤트 | 필드 |
  |---|---|
  | `PreToolUse` | `tool_name`, `tool_input`, `tool_use_id` |
  | `PostToolUse` | 위 + `tool_response` |
  | `PostToolUseFailure` | `tool_name`, `tool_input`, `tool_use_id`, `error` |
  | `UserPromptSubmit` | `prompt` |
  | `Stop` | `stop_hook_active`, `last_assistant_message` |
  | `SubagentStop` | `stop_hook_active`, `agent_id`, `agent_type`, `last_assistant_message` |
  | `SessionStart` | `source`(`startup`·`resume`·`clear`·`compact`), `model` |
  | `SessionEnd` | `reason`(`clear`·`resume`·`prompt_input_exit`·`other`) |
  | `PreCompact` | `trigger`, `custom_instructions` |
  | `Notification` | `message`, `notification_type`(`permission_prompt`·`idle_prompt`) |
  | `PermissionRequest` | `tool_name`, `tool_input` |
  | `StopFailure` | `error`(Claude Code 값 중 맞는 것, 나머지 `unknown`), `error_details` |

  Claude Code에만 있는 필드(`prompt_id`, `effort`, `session_title`, `background_tasks` 등)는 넣지 않는다.
  - `transcript_path`: 실행기가 자기 기록 파일을 가질 때만 넣는다. SDK 실행기는 SDK 세션 JSONL 경로(`RunnerSession`에 `transcriptPath()`를 더한다). 자체 루프에서는 넣지 않는다. 이 형식에 기대는 훅(예: 사용자의 `korean-check.py`)은 자체 루프로 갈 때 `harness_transcript_path`를 읽도록 고쳐야 한다.
  - `harness_transcript_path`: 하네스 세션 기록(spec 1 8절 형식).
- 출력 해석:
  - 종료 코드 0: stdout이 JSON 객체면 필드를 읽는다. JSON이 아니면 `UserPromptSubmit`·`SessionStart`에서는 맥락으로 더하고, `PreCompact`에서는 압축 지시로 쓴다. 나머지 이벤트에서는 버린다.
  - 종료 코드 2: `PreToolUse`는 호출 막기, `UserPromptSubmit`은 입력 막기, `Stop`·`SubagentStop`은 멈추지 않고 계속, `PreCompact`는 압축 막기. 이유는 stderr. `PostToolUse`·`PostToolUseFailure`는 stderr를 모델에 보인다. `SessionStart`·`SessionEnd`는 stderr를 안내 줄로. `Notification`·`StopFailure`·`PermissionRequest`는 무시.
  - 그 밖: 경고 한 줄, 계속(`onFailure: "block"`이면 2와 같이).
  - JSON 공통: `continue: false`(턴 멈춤, `stopReason`), `systemMessage`(안내 줄). 최상위 `decision: "block"` + `reason`(`UserPromptSubmit`·`PostToolUse`·`PostToolUseFailure`·`Stop`·`SubagentStop`·`PreCompact`). `PreToolUse`는 예전(deprecated) 모양인 최상위 `decision`도 읽는다: `"block"`은 `permissionDecision: "deny"`(이유는 `reason`), `"approve"`는 `"allow"`. `hookSpecificOutput.permissionDecision`이 있으면 그것이 우선이다(R92).
  - `hookSpecificOutput`: `PreToolUse`는 `permissionDecision`(`allow`·`deny`·`ask`·`defer`), `permissionDecisionReason`, `updatedInput`, `additionalContext`. `PostToolUse`·`PostToolUseFailure`·`UserPromptSubmit`·`Stop`·`SubagentStop`·`SessionStart`는 `additionalContext`. `PermissionRequest`는 `decision: { behavior: "allow" | "deny", updatedInput?, message? }`(allow의 `updatedInput`은 실행기 계약 `ToolPermissionDecision`의 allow `updatedInput`으로 넘겨 그 입력으로 실행한다). `updatedPermissions`·`updatedToolOutput`·`sessionTitle` 등은 읽지 않고 처음 한 번 경고.
  - `additionalContext`·`systemMessage`·일반 stdout은 각각 10,000자에서 자른다.
  - 출처: `code.claude.com/docs/en/hooks`(2026-12-16 확인).
- 타임아웃: 항목의 `timeout`(초). 없으면 Claude Code 기본값: 600초, `UserPromptSubmit`은 30초, `SessionEnd`는 그 이벤트의 훅 전체가 1.5초를 나눠 쓴다(항목 `timeout`으로 최대 60초). 넘으면 프로세스를 끝내고 출력을 버리며 경고 한 줄. `PreToolUse`에서 시간이 넘어도 막지 않는다(`onFailure: "block"`이면 막는다).
- 명령 항목의 필드: `command`, `timeout`, `onFailure`(`continue`·`block`), `async`(기다리지 않고 결과를 버림), `args`(있으면 셸 없이 `command`를 실행 파일로, `args`를 인자로). `shell: "powershell"`은 지원하지 않는 항목으로 둔다.
- `HookOutcome`(spec 1 5절)에 `permissionDecision?: "allow" | "ask" | "deny"`, `updatedInput?`, `stop?: { reason }`, `systemMessage?`을 더한다. 분배기 합치기: `deny`·`block`이 하나라도 있으면 막기, 그다음 `ask`, 그다음 `allow`(`defer`는 결정 없음으로 본다). `updatedInput`은 마지막 것. `additionalContext`는 이어 붙임.
- `Stop`에서 막기(`decision: "block"`)는 Claude Code처럼 이유를 입력으로 넣어 턴을 이어 간다. 두 번째부터 입력에 `stop_hook_active: true`.

## 7. 실행기 연결

- `RunnerConfig`:
  - `loadExternalSettings`를 지운다. SDK 실행기는 항상 `settingSources: []`.
  - `systemAppend`: 룰북 + 스킬 목록 + 인격 소개.
  - `mcpServers`: 3절의 MCP(Claude Code `mcpServers` 모양 그대로 SDK에 넘긴다).
  - `tools`에 `use_skill`을 더한다. `disabledBuiltinTools`에 `Skill`을 더한다.
- `use_skill` 도구: 입력 `{ name }`. 스킬의 `SKILL.md` 본문과 폴더 절대 경로를 돌려준다. 모르는 이름이면 있는 이름 목록과 함께 오류. 시스템 append에는 "## 스킬" 아래 `이름 — 설명`(SKILL.md 앞머리의 `description`) 목록과 "스킬이 맞으면 `use_skill`로 불러 따른다"는 안내.
- 훅: SDK `hooks`는 spec 1처럼 지점마다 `callbacks.hook`으로 잇는다. 사용자 훅은 하네스 분배기 안에서 돈다. SDK `settings` 옵션은 쓰지 않는다.
- 엔진 기본 플러그인: `settingSources: []`에서도 실리면(probe 1) 끄는 방법을 쓴다. 끌 수 없으면 룰북을 직접 넣는 대신 엔진이 읽게 둘지 다시 정한다(이 spec의 결정을 바꾸는 일이라 사용자 확인).

## 8. 에러 처리

| 상황 | 동작 |
|---|---|
| 하네스 파일이 깨짐 | 그 파일만 빈 값, 경고 한 번. 대화 계속 |
| MCP 서버 연결 실패 | 서버별 경고 한 줄, 나머지로 진행 |
| 훅 타임아웃·실행 실패 | 경고 한 줄, 계속. 막기는 종료 코드 2와 `decision: "block"`·`permissionDecision: "deny"`만 |
| 가져오기 중 항목 실패 | 항목마다 따로 저장. 실패는 이유와 함께 건너뛰고 결과 줄에 |
| 소스 어댑터 예외 | 그 소스만 "읽지 못함 — <이유>" |
| 룰북 합치기 모델 실패 | "그대로 덧붙이기 / 건너뛰기" |
| 플러그인 복사 실패 | 그 플러그인 항목 전부 실패. 복사하다 만 폴더는 지운다 |
| 해석 못하는 권한 규칙 | 적용하지 않음, 목록 표시, 경고 한 번 |

## 9. 테스트

실제 API와 실제 `~/.claude`·`~/.codex` 등은 쓰지 않는다. 임시 폴더에 소스 고정 파일을 만든다.

- 저장소: 읽기(없음·깨짐·정상), 원자적 쓰기와 실패 때 tmp 정리, `sources.json` 갱신.
- 소스 어댑터: CLI마다 감지·항목·지문·`importable`. Claude Code 플러그인 복사와 변수 바꾸기, 새 버전 복사와 옛 복사본 지우기.
- 항목 상태 표 전부와 `ignored`.
- 룰북: 첫 소스 그대로, 합치기(가짜 `ModelClient`)의 더하기·충돌·실패, `@경로` 펼치기와 복사.
- 구성 해석: 룰북 순서·파일 이름 설정, 신뢰 여부별 포함·제외, 이름 충돌, `disabled`, 하위 디렉터리 룰북을 한 번만 더하기.
- 권한: 규칙 문법 해석 표(복합 명령, 경로 기준, 도메인, MCP 서버 단위, 해석 못함), 판단 순서 1~8단계(bypass, ask 규칙, 훅의 allow가 deny를 못 넘음, `PermissionRequest`), 항상 허용 규칙과 문구, 저장 위치.
- 사용자 훅: 셸 스크립트 고정 파일로 종료 코드 0·2·1, JSON 필드, 비 JSON stdout, 타임아웃, 병렬, matcher, 환경 변수, `Stop` 막기와 `stop_hook_active`.
- 처음 여는 프로젝트: TTY·비 TTY, `newProjects` 값별.
- `/import`·`/permissions`·`/trust` 명령: 가짜 질문 창.
- 실행기 연결: 가짜 `queryFn`으로 `settingSources: []`, `disallowedTools`에 `Skill`, `mcpServers`, `PreToolUse`의 `permissionDecision`.
- 첫 실행: 빈 하네스이고 TTY면 연결 전 시작 흐름(`beforeStart`)이 `/import` 흐름을 연다. 취소·건너뛰기여도 `sources.json`을 만들어 다음 시작은 첫 실행이 아니다. 시작 명령(`/resume` 고르기 등)은 시작 흐름이 끝난 뒤 돈다.

## 10. 구현 전 확인 (probe)

버릴 스크립트로 SDK(지금 버전, `claude-haiku-5-5`)에서 확인하고 `docs/suberpowers/notes/probe-results.md`에 적는다.

1. `settingSources: []`일 때 엔진 기본 플러그인(`cc-plugin-agents-md` 등)·기본 스킬이 실리는가. 실리면 끄는 옵션.
2. `disallowedTools: ["Skill"]`로 내장 스킬 도구가 꺼지는가.
3. SDK `PreToolUse` 훅의 `permissionDecision`(`allow`·`ask`·`deny`)과 `updatedInput`이 `auto`·`default`에서 지켜지는가. `ask`면 `canUseTool`이 불리는가.
4. `PostToolUse`의 `additionalContext`가 다음 모델 호출에 보이는가(하위 디렉터리 룰북).
5. SDK 세션 JSONL 경로를 실행기가 알 수 있는가(`transcript_path`).

## 11. spec 3에서 정할 것

PRD와 결정을 맞추며 나온, 화면 쪽 판단이다.

- 입력 이미지: `UserInput`에 이미지를 더하는 시점.
- `thinking_delta`(생각)를 대화 화면에 보일지.
- 인격 표시(런타임 구독)를 하네스 이벤트로 합칠지.
- 세션 요약·인수인계를 실행기 턴으로 할지 `ModelClient`로 할지, 그 입력을 기록에 어떻게 남길지.
- 호출 단위 사용 기록을 `usage.json`에 둘지 세션 기록의 `turn_result`를 읽을지(인격 one-shot·조사 세션 비용 포함).
- 빈 화면에서 실행기 연결을 미리 열 때 `SessionStart` 훅을 부르는 시점.
- 생성물 목록, 직접 합치기 편집기, 가져오기 화면.
