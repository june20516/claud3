#!/usr/bin/env bash
# 현재 디렉터리(안정판 worktree)에서 GUI .app을 만들어 ~/Applications에 바꿔 둔다.
# 인자 1: 실패 안내 뒤에 붙일 부르는 쪽(승격·되돌리기)의 단계 결과 문구.
# 실패하면 안내만 stderr로 내고 1로 끝난다(부르는 쪽이 무시한다).
set -uo pipefail

stage_note="${1:-}"

fail() {
  if [[ -n "$stage_note" ]]; then
    echo "$1. $stage_note" >&2
  else
    echo "$1" >&2
  fi
  exit 1
}

build_app() {
  local product app_src app_dst app_tmp
  product="$(node -p "require('./package.json').productName")" || return 1
  # 패키징한 SDK 실행 파일이 darwin-arm64 패키지라 Apple Silicon 출력 폴더만 쓴다.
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

# GUI 이전 태그로 되돌리면 그 안정판에는 패키징 스크립트가 없다.
has_package_script="$(node -p "Boolean(require('./package.json').scripts?.['gui:package'])" 2> /dev/null)"
if [[ "$has_package_script" != "true" ]]; then
  fail "이 안정판에는 GUI 패키징(gui:package)이 없어 앱(.app)을 만들지 않았습니다"
fi

if ! build_app; then
  fail "앱(.app)을 만들지 못했습니다"
fi
