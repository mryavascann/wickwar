#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
src=$PWD
if [ "${1:-}" = --kuru ]; then
  echo 'cargo build-sbf --tools-version v1.58 --arch v3'
  echo 'Anchor idl-build -> target-out/wickwar.json'
  cd "$src"
  if command -v node >/dev/null; then
    exec node scripts/e2e.mjs --kuru
  fi
  exec node.exe scripts/e2e.mjs --kuru
fi
features=()
output=wickwar.so
if [ "${1:-}" = --mainnet ]; then
  features=(--features mainnet)
  output=wickwar-mainnet.so
  shift
fi
[ "$#" = 0 ] || { echo 'Usage: wsl-build.sh [--kuru | --mainnet]' >&2; exit 2; }
[ ! -e "$HOME/.cargo/env" ] || source "$HOME/.cargo/env"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
dst="$HOME/wickwar-onchain"
mkdir -p "$dst" "$src/target-out"
work=$(mktemp -d "$dst/build.XXXXXXXX")
cd "$src"
# Only selected sources cross the WSL boundary. Keep previous build trees intact.
mkdir -p "$work/programs/wickwar" "$work/engine"
cp Anchor.toml Cargo.toml Cargo.lock "$work/"
cp -r engine/{src,Cargo.toml} "$work/engine/"
cp programs/{Cargo.toml,Cargo.lock} "$work/programs/"
cp -r programs/wickwar/{src,Cargo.toml} "$work/programs/wickwar/"
if [ -f spec/golden-matches.json ] && [ ! -e ../spec/golden-matches.json ]; then
  mkdir -p ../spec
  cp -n spec/golden-matches.json ../spec/
fi
cd "$work/programs/wickwar"
export ANCHOR_IDL_BUILD_PROGRAM_PATH="$PWD"
cargo test --locked --lib "${features[@]}"
cargo test --locked --features idl-build "${features[@]}" __anchor_private_print_idl -- --nocapture --test-threads=1 > "$work/idl.log"
python3 "$src/scripts/idl.py" "$work/idl.log" "$work/wickwar.json"
cargo build-sbf --tools-version v1.58 --arch v3 "${features[@]}"
test -s "$work/programs/target/deploy/wickwar.so"
cp "$work/programs/target/deploy/wickwar.so" "$src/target-out/$output"
cp "$work/wickwar.json" "$src/target-out/"
echo "Built target-out/$output and target-out/wickwar.json"
