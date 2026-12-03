#!/usr/bin/env bash
# Compile the Landlock confinement helper when its binary is missing or older
# than its source. The backend starts every Git command and every document
# conversion through this program, so a fresh checkout needs it before the
# backend starts or its tests run. A C compiler with the static C library is
# required; the binary carries no shared-library dependency.
set -euo pipefail
cd "$(dirname "$0")/.."
SOURCE=backend/native/desk-confine.c
OUTPUT=backend/dist/native/desk-confine
if [ -f "$OUTPUT" ] && [ "$OUTPUT" -nt "$SOURCE" ]; then
  exit 0
fi
if ! command -v cc >/dev/null 2>&1; then
  echo "build-native: cc is required to compile $SOURCE into $OUTPUT," >&2
  echo "build-native: the confinement program every Git and LibreOffice call runs through;" >&2
  echo "build-native: install a C compiler and the static C library (libc-dev)." >&2
  exit 1
fi
mkdir -p "$(dirname "$OUTPUT")"
cc -static -O2 -Wall -Wextra -Werror -o "$OUTPUT" "$SOURCE"
