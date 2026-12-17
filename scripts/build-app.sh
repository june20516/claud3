#!/usr/bin/env bash
# 현재 디렉터리(안정판 worktree)에서 GUI .app을 만들어 ~/Applications에 바꿔 둔다.
# 실패하면 안내만 stderr로 내고 1로 끝난다(부르는 쪽이 무시한다).
set -uo pipefail

build_app() {
  local product app_src app_dst app_tmp
  product="$(node -p "require('./package.json').productName")" || return 1
  app_src="release/mac-arm64/$product.app"
  app_dst="$HOME/Applications/$product.app"
  app_tmp="$HOME/Applications/.$product.app.new"

  npm run gui:package || return 1
  [[ -d "$app_src" ]] || return 1
  mkdir -p "$HOME/Applications" || return 1
  rm -rf "$app_tmp" || return 1
  cp -R "$app_src" "$app_tmp" || return 1
  # 복사가 끝난 뒤에만 바꿔, 복사가 실패하면 기존 앱이 남는다.
  rm -rf "$app_dst" || return 1
  mv "$app_tmp" "$app_dst" || return 1
}

if ! build_app; then
  echo "앱(.app)을 만들지 못했습니다. 터미널 안정판은 승격됐습니다" >&2
  exit 1
fi
