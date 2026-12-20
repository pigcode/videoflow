#!/bin/zsh
# Put this file next to VideoFlow.app, or install VideoFlow in Applications.
set -eu
for app in "${0:A:h}/VideoFlow.app" "$HOME/Applications/VideoFlow.app" "/Applications/VideoFlow.app"; do
  if [[ -x "$app/Contents/MacOS/VideoFlow" ]]; then
    exec /usr/bin/open -n "$app" --args --web-a100
  fi
done
print -u2 '请将脚本与 VideoFlow.app 放在同一目录，或将应用安装到 Applications。'
exit 1
