#!/usr/bin/env bash
# 현재 커밋을 안정판으로 승격한다: 테스트·빌드 통과 → stable-N 태그 → 안정판 worktree 갱신 → 전역 claud3 연결.
set -euo pipefail

# 안정판 worktree에서 .app을 만들어 ~/Applications에 바꿔 둔다. 실패해도 스크립트는 계속된다.
build_app() {
  local product app_src app_dst
  product="$(node -p "require('./package.json').productName")" || return 1
  app_src="release/mac-arm64/$product.app"
  app_dst="$HOME/Applications/$product.app"
  npm run gui:package || return 1
  [[ -d "$app_src" ]] || return 1
  mkdir -p "$HOME/Applications"
  rm -rf "$app_dst"
  cp -R "$app_src" "$app_dst"
}

STABLE_DIR="${CLAUD3_STABLE_DIR:-$HOME/.local/share/claud3/stable}"
REPO_DIR="$(git rev-parse --show-toplevel)"
cd "$REPO_DIR"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "작업 트리에 커밋하지 않은 변경이 있어 승격하지 않습니다." >&2
  exit 1
fi

npm test
npm run build

last_number="$(git tag --list 'stable-*' | sed 's/^stable-//' | grep -E '^[0-9]+$' | sort -n | tail -1 || true)"
next_tag="stable-$(( ${last_number:-0} + 1 ))"
git tag "$next_tag"

if [[ -d "$STABLE_DIR" ]]; then
  git -C "$STABLE_DIR" checkout --quiet --detach "$next_tag"
else
  mkdir -p "$(dirname "$STABLE_DIR")"
  git worktree add --detach "$STABLE_DIR" "$next_tag"
fi

(cd "$STABLE_DIR" && npm ci && npm run build)

(cd "$STABLE_DIR" && if ! build_app; then echo "앱(.app)을 만들지 못했습니다. 터미널 안정판은 승격됐습니다" >&2; fi)

if ! command -v claud3 > /dev/null; then
  (cd "$STABLE_DIR" && npm link)
fi

echo "안정판: $next_tag"
