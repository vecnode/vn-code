#!/bin/sh
# Build vn-code and keep the launchable copy outside the repository.
#
# On Windows the helper is native/build.ps1, because a DSH-sandboxed workspace
# carries the Low mandatory integrity label there and an executable built inside
# it inherits that label and runs at Low integrity. On macOS and Linux there is
# no such label; this script still builds into the user's cache and installs a
# stable copy under ~/.local/bin (or XDG_BIN_HOME).
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
profile=release
cargo_flags='--release'

usage() {
    printf '%s\n' \
        'Usage: ./native/build.sh [--debug]' \
        '' \
        '  --debug   build the debug profile instead of release' \
        '  --help    print this help and exit' \
        '' \
        'Builds into ${XDG_CACHE_HOME:-$HOME/.cache}/vn-code/build and installs' \
        'the executable at ${XDG_BIN_HOME:-$HOME/.local/bin}/vn-code.'
}

while [ $# -gt 0 ]; do
    case "$1" in
        --debug)
            profile=debug
            cargo_flags=''
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            printf 'vncode: unknown option "%s"\n' "$1" >&2
            usage >&2
            exit 2
            ;;
    esac
    shift
done

cache_root="${XDG_CACHE_HOME:-$HOME/.cache}"
target_root="$cache_root/vn-code/build"
bin_dir="${XDG_BIN_HOME:-$HOME/.local/bin}"
built="$target_root/$profile/vn-code"
dest="$bin_dir/vn-code"

printf 'Building vn-code (%s) with target directory %s ...\n' "$profile" "$target_root"
if [ -n "$cargo_flags" ]; then
    cargo build --manifest-path "$script_dir/Cargo.toml" --target-dir "$target_root" --release
else
    cargo build --manifest-path "$script_dir/Cargo.toml" --target-dir "$target_root"
fi

if [ ! -f "$built" ]; then
    printf 'vncode: the build did not produce %s\n' "$built" >&2
    exit 1
fi

mkdir -p "$bin_dir"
cp "$built" "$dest"
chmod +x "$dest"

printf '\nBuilt: %s\n' "$dest"
printf 'Launch that copy.\n'
