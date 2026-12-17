#!/usr/bin/env bash
# 안정판 worktree를 직전 stable-N 태그로 되돌린다.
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

if [[ ! -d "$STABLE_DIR" ]]; then
  echo "안정판 worktree가 없습니다: $STABLE_DIR" >&2
  exit 1
fi

current_tag="$(git -C "$STABLE_DIR" describe --tags --exact-match --match 'stable-*' 2> /dev/null || true)"
if [[ -z "$current_tag" ]]; then
  echo "안정판이 stable-N 태그를 가리키고 있지 않습니다." >&2
  exit 1
fi

previous_tag="stable-$(( ${current_tag#stable-} - 1 ))"
if ! git -C "$STABLE_DIR" rev-parse --quiet --verify "refs/tags/$previous_tag" > /dev/null; then
  echo "되돌릴 이전 안정판($previous_tag)이 없습니다. 현재 안정판: $current_tag" >&2
  exit 1
fi

git -C "$STABLE_DIR" checkout --quiet --detach "$previous_tag"
(cd "$STABLE_DIR" && npm ci && npm run build)

(cd "$STABLE_DIR" && if ! build_app; then echo "앱(.app)을 만들지 못했습니다. 터미널 안정판은 승격됐습니다" >&2; fi)

echo "안정판: $previous_tag (이전: $current_tag)"
