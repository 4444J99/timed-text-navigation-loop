#!/usr/bin/env bash
# CI installs with a time limit per attempt, so a stalled mirror costs one attempt and not the job.
# Usage: ci-install.sh ffmpeg | chromium   (chromium: run where node_modules/.bin/playwright exists)
set -u
attempts=3

# retry <limit> [sudo] <command...>
retry() {
  local limit=$1 n status=0
  local -a run=(timeout --kill-after=30s "$limit")
  shift
  if [ "$1" = sudo ]; then
    shift
    # timeout runs as root so it can stop root's children.
    run=(sudo env "PATH=$PATH" DEBIAN_FRONTEND=noninteractive "${run[@]}")
  fi
  for ((n = 1; n <= attempts; n++)); do
    "${run[@]}" "$@" && return 0
    status=$?
    echo "ci-install: attempt $n of $attempts failed (exit $status): $*" >&2
    if ((n < attempts)); then
      sudo DEBIAN_FRONTEND=noninteractive timeout --kill-after=10s 60s dpkg --configure -a || true
      sleep 10
    fi
  done
  return "$status"
}

apt_limits() {
  printf '%s\n' \
    'Acquire::http::Timeout "30";' \
    'Acquire::https::Timeout "30";' \
    'Acquire::Retries "3";' \
    'DPkg::Lock::Timeout "60";' | sudo tee /etc/apt/apt.conf.d/99ci-timeout >/dev/null
}

case "${1:-}" in
  ffmpeg)
    apt_limits
    # Without Error-Mode=any a failed fetch exits 0 and is never retried. A broken
    # third-party index must not fail the job, so the install below decides.
    retry 60s sudo apt-get update -qq -o APT::Update::Error-Mode=any || true
    retry 300s sudo apt-get install -y -qq --no-install-recommends ffmpeg || exit
    ;;
  chromium)
    apt_limits
    retry 360s sudo node_modules/.bin/playwright install-deps chromium || exit
    retry 240s node_modules/.bin/playwright install chromium || exit
    ;;
  *)
    echo "usage: ci-install.sh ffmpeg | chromium" >&2
    exit 2
    ;;
esac
