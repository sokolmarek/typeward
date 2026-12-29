#!/bin/sh
# Installs a package on a system with nothing else on it, and asks whether every
# library of the program came along. The job that uses the app cannot tell: its
# screen and its driver bring most of these libraries themselves.
#
#   docker run --rm -v <folder of the package>:/new:ro -v "$PWD/scripts/check-installers:/check:ro" \
#     ubuntu:24.04 sh /check/bare.sh /new/<file>.deb
set -eu

# Only what the package asks for by name: what others recommend is not on every
# computer.
case $1 in
*.deb)
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-install-recommends "$1"
  ;;
*.rpm) dnf install -yq --setopt=install_weak_deps=False "$1" ;;
esac

linked=$(ldd /usr/bin/typeward 2>&1) || { echo "$linked"; exit 1; }
echo "$linked"
# A library, or a version of a symbol that the one here is too old for.
if echo "$linked" | grep "not found"; then
  echo "::error::The package does not bring every library that the program needs."
  exit 1
fi
echo "The package brings every library that the program needs."
