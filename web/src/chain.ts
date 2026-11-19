import { BrowserProvider, Contract, JsonRpcProvider, Wallet, type Eip1193Provider, type Signer } from "ethers";
import { ZamaSDK } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { web } from "@zama-fhe/sdk/web";
import { sepolia } from "@zama-fhe/sdk/chains";
import abi from "./abi.json";

export const CONTRACT = (import.meta.env.VITE_MANIFEST_ADDRESS ??
  "0xe6408a6860Ef8E93691ab323276389B01e1f79F7") as `0x${string}`;
export const DEPLOY_BLOCK = Number(import.meta.env.VITE_DEPLOY_BLOCK ?? 12167407);
export const RPC_URL = import.meta.env.VITE_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
export const EXPLORER = "https://sepolia.etherscan.io";
const SEPOLIA_HEX = "0xaa36a7";

export const reader = new JsonRpcProvider(RPC_URL, 11155111, { staticNetwork: true });
export const readGame = new Contract(CONTRACT, abi, reader);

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

/** Sends a transaction and pins later reads to its block. */
export async function send(call: Promise<{ wait: () => Promise<unknown>; hash: string }>) {
  const tx = await call;
  const rc = (await tx.wait()) as { blockNumber: number };
  pinnedBlock = rc.blockNumber;
  return tx.hash;
}

/** Decrypts handles the connected player is allowed to read (asks for one signature per session). */
export async function decryptMine(handles: string[]): Promise<Record<string, bigint>> {
  if (!sdk) throw new Error("Wallet not connected");
  const res = await retry(() =>
    sdk!.decryption.decryptValues(
      handles.map((h) => ({ encryptedValue: h as `0x${string}`, contractAddress: CONTRACT })),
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
