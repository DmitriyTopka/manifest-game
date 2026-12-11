import { BrowserProvider, Contract, JsonRpcProvider, Wallet, type Eip1193Provider, type Signer } from "ethers";
import { ZamaSDK } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { web } from "@zama-fhe/sdk/web";
import { sepolia } from "@zama-fhe/sdk/chains";
import abi from "./abi.json";

// `?v1` opens the first deployment (solo matches only, no stakes), so links to matches played there keep working.
const V1 = new URLSearchParams(location.search).has("v1");
export const CONTRACT = (
  V1
    ? "0xe6408a6860Ef8E93691ab323276389B01e1f79F7"
    : (import.meta.env.VITE_MANIFEST_ADDRESS ?? "0x9AD4F05e9Bc53829FE6b74d4A2A3a552e3c0e49E")
) as `0x${string}`;
export const DEPLOY_BLOCK = V1 ? 12167407 : Number(import.meta.env.VITE_DEPLOY_BLOCK ?? 12215368);
/** Query suffix that keeps the chosen deployment when the page links to itself. */
export const V = V1 ? "&v1" : "";
export const RPC_URL = import.meta.env.VITE_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
export const EXPLORER = "https://sepolia.etherscan.io";
const SEPOLIA_HEX = "0xaa36a7";

export const reader = new JsonRpcProvider(RPC_URL, 11155111, { staticNetwork: true });
// The default public node prunes logs older than a few days, so the replay page reads events from a node that keeps
// the full history and accepts wide getLogs ranges.
export const LOGS_RPC_URL = import.meta.env.VITE_LOGS_RPC_URL ?? "https://sepolia.gateway.tenderly.co";
export const logsReader = new JsonRpcProvider(LOGS_RPC_URL, 11155111, { staticNetwork: true });
export const readGame = new Contract(CONTRACT, abi, reader);

// Stakes are paid in a confidential ERC-7984 token. On Sepolia it is Zama's cUSDT mock, a wrapper around a USDT mock
// whose mint is public, so test tokens cost nothing but gas.
const TOKEN_ABI = [
  "function underlying() view returns (address)",
  "function decimals() view returns (uint8)",
  "function wrap(address to, uint256 amount) returns (bytes32)",
  "function setOperator(address operator, uint48 until)",
  "function isOperator(address holder, address spender) view returns (bool)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
];
const USDT_ABI = [
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
];
export const UNIT = 1_000_000n; // cUSDT has 6 decimals
let tokenAddr: string | null = null;
export async function stakeToken() {
  tokenAddr ??= (await retry(() => readGame.stakeToken())) as string;
  return tokenAddr;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider & { on?: (e: string, cb: (...a: unknown[]) => void) => void };
  }
}

/**
 * Public RPCs are load-balanced, so a read right after a transaction can land on a node one block behind.
 * Every read after one of our transactions is pinned to that block and retried until the node has it.
 */
let pinnedBlock = 0;
export const pin = () => (pinnedBlock ? { blockTag: pinnedBlock } : {});
/**
 * Moves the pin up to the newest block a node reports, so moves made by the other player (or the house bot) show up.
 * Without this a page that sent one transaction would keep reading that block until it sent the next one.
 */
export async function bumpPin() {
  if (!pinnedBlock) return;
  try {
    const head = await reader.getBlockNumber();
    if (head > pinnedBlock) pinnedBlock = head;
  } catch {
    /* keep the old pin; the next poll tries again */
  }
}

export async function retry<T>(fn: () => Promise<T>, tries = 20, waitMs = 2500): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

let signer: Signer | null = null;
let sdk: ZamaSDK | null = null;
let readOnlySdk: ZamaSDK | null = null;

export function hasWallet() {
  return typeof window.ethereum !== "undefined";
}

export async function connect(): Promise<string> {
  if (!window.ethereum)
    throw new Error("No wallet found. Install MetaMask, or watch a finished match without a wallet.");
  const bp = new BrowserProvider(window.ethereum);
  await bp.send("eth_requestAccounts", []);
  const net = await bp.getNetwork();
  if (net.chainId !== 11155111n) {
    try {
      await bp.send("wallet_switchEthereumChain", [{ chainId: SEPOLIA_HEX }]);
    } catch {
      throw new Error("Please switch your wallet to the Sepolia test network.");
    }
  }
  signer = await new BrowserProvider(window.ethereum).getSigner();
  sdk = new ZamaSDK(
    createConfig({
      chains: [sepolia],
      relayers: { [sepolia.id]: web() },
      ethereum: window.ethereum as never,
      provider: reader as never,
      telemetry: false,
    } as never),
  );
  return signer.getAddress();
}

export function writeGame() {
  if (!signer) throw new Error("Wallet not connected");
  return new Contract(CONTRACT, abi, signer);
}

export async function tokens() {
  if (!signer) throw new Error("Wallet not connected");
  const t = await stakeToken();
  const read = new Contract(t, TOKEN_ABI, reader);
  const usdtAddr = (await retry(() => read.underlying())) as string;
  return {
    address: t,
    read,
    write: new Contract(t, TOKEN_ABI, signer),
    usdtRead: new Contract(usdtAddr, USDT_ABI, reader),
    usdtWrite: new Contract(usdtAddr, USDT_ABI, signer),
  };
}

/** Sends a transaction and pins later reads to its block. */
export async function send(call: Promise<{ wait: () => Promise<unknown>; hash: string }>) {
  const tx = await call;
  const rc = (await tx.wait()) as { blockNumber: number };
  pinnedBlock = rc.blockNumber;
  return tx.hash;
}

/**
 * Like send(), but rebuilds the transaction if gas estimation fails. Right after our own transaction a load-balanced
 * RPC can estimate on a node that has not seen it yet (an approve, an operator grant) and revert on stale state.
 * A rejection in the wallet is never retried.
 */
export async function sendFresh(make: () => Promise<{ wait: () => Promise<unknown>; hash: string }>, tries = 6) {
  for (let i = 1; ; i++) {
    try {
      return await send(make());
    } catch (e) {
      const code = (e as { code?: unknown })?.code;
      if (i >= tries || code === "ACTION_REJECTED" || code === 4001) throw e;
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

/** Decrypts handles the connected player is allowed to read (asks for one signature per session). */
export async function decryptMine(handles: string[], contract: string = CONTRACT): Promise<Record<string, bigint>> {
  if (!sdk) throw new Error("Wallet not connected");
  const res = await retry(() =>
    sdk!.decryption.decryptValues(
      handles.map((h) => ({ encryptedValue: h as `0x${string}`, contractAddress: contract as `0x${string}` })),
    ),
  );
  const out: Record<string, bigint> = {};
  for (const h of handles) out[h] = BigInt(res[h as `0x${string}`] as unknown as bigint | number);
  return out;
}

/** Public decryption with KMS signatures. Works without a wallet. */
export async function decryptPublic(handle: string) {
  if (!readOnlySdk) {
    // A throwaway key: the relayer needs a signer object to build the client, but nothing is ever signed with it.
    const dummy = Wallet.createRandom().connect(reader);
    readOnlySdk = new ZamaSDK(
      createConfig({
        chains: [sepolia],
        relayers: { [sepolia.id]: web() },
        signer: dummy as never,
        telemetry: false,
      } as never),
    );
  }
  const client = sdk ?? readOnlySdk;
  const t0 = performance.now();
  const r = await retry(() =>
    client.relayer.decryptPublicValuesWithSignatures({ encryptedValues: [handle as `0x${string}`] }),
  );
  return {
    value: Number(r.clearValues[0].value),
    cleartexts: r.checkSignaturesArgs.abiEncodedCleartexts,
    proof: r.checkSignaturesArgs.decryptionProof,
    ms: Math.round(performance.now() - t0),
  };
}

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const txLink = (h: string) => `${EXPLORER}/tx/${h}`;
