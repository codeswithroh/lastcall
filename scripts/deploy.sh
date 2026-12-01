#!/usr/bin/env bash
# Deploys Lastcall to Reactive Lasna + Unichain Sepolia + Base Sepolia and wires it up.
# Usage: scripts/deploy.sh   (reads .env at the repo root)
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
: "${PRIVATE_KEY:?set PRIVATE_KEY in .env}"
cd contracts
export FOUNDRY_DISABLE_NIGHTLY_WARNING=1

UNI_PROXY=0x775c9B990ADe401060B78D0e98684eEf8d2466C1
UNI_CHAIN=1301
OUT=deployments/testnet.json

create() { # rpc, contract, extra args...
  local rpc=$1 c=$2; shift 2
  forge create --broadcast --rpc-url "$rpc" --private-key "$PRIVATE_KEY" "$c" "$@" 2>&1 \
    | tee /dev/stderr | awk '/Deployed to:/ {print $3}'
}

ME=$(cast wallet address --private-key "$PRIVATE_KEY")
LASNA_BAL=$(cast balance --rpc-url "$LASNA_RPC" "$ME")
if [ "$(echo "$LASNA_BAL < 6000000000000000000" | bc)" = 1 ]; then
  echo "== Base Sepolia: buy lREACT from the Reactive faucet (0.1 ETH -> 10 lREACT)"
  cast send --rpc-url "$BASE_SEPOLIA_RPC" --private-key "$PRIVATE_KEY" \
    0x2afaFD298b23b62760711756088F75B7409f5967 "request(address)" "$ME" --value 0.1ether >/dev/null
  for i in $(seq 1 60); do
    LASNA_BAL=$(cast balance --rpc-url "$LASNA_RPC" "$ME")
    [ "$(echo "$LASNA_BAL >= 6000000000000000000" | bc)" = 1 ] && break
    sleep 5
  done
  echo "Lasna balance: $(cast from-wei "$LASNA_BAL") lREACT"
fi

echo "== Lasna: LastcallResolver"
RESOLVER=$(create "$LASNA_RPC" src/reactive/LastcallResolver.sol:LastcallResolver --value 5ether)

echo "== Unichain Sepolia: CTF, tUSD, hub"
CTF=$(create "$UNICHAIN_SEPOLIA_RPC" lib/conditional-tokens/contracts/ConditionalTokens.sol:ConditionalTokens)
USD=$(create "$UNICHAIN_SEPOLIA_RPC" src/unichain/TestUSD.sol:TestUSD)
HUB=$(create "$UNICHAIN_SEPOLIA_RPC" src/unichain/LastcallHub.sol:LastcallHub --value 0.02ether \
  --constructor-args "$UNI_PROXY" "$RESOLVER" "$CTF" "$USD")

echo "== Base Sepolia: DemoFeed"
FEED=$(create "$BASE_SEPOLIA_RPC" src/base/DemoFeed.sol:DemoFeed --constructor-args "ETH / USD" 350000000000)

echo "== Lasna: wire resolver -> hub"
cast send --rpc-url "$LASNA_RPC" --private-key "$PRIVATE_KEY" "$RESOLVER" "setHub(uint256,address)" "$UNI_CHAIN" "$HUB" >/dev/null

cat > "$OUT" <<JSON
{
  "lasna":   { "chainId": 5318007, "resolver": "$RESOLVER" },
  "unichain":{ "chainId": 1301, "hub": "$HUB", "ctf": "$CTF", "tusd": "$USD", "callbackProxy": "$UNI_PROXY" },
  "base":    { "chainId": 84532, "demoFeed": "$FEED" }
}
JSON
echo "Wrote contracts/$OUT"; cat "$OUT"
