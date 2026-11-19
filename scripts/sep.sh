#!/bin/zsh
# Runs a hardhat command against Sepolia with the deployer seed read from a local file (never printed).
SECRETS="${MANIFEST_SECRETS:-$(dirname $0)/../../.secrets/sepolia_deployer.json}"
export MNEMONIC="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1])).mnemonic)' "$SECRETS")"
export SEPOLIA_RPC_URL="${SEPOLIA_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}"
exec npx hardhat "$@" --network sepolia
