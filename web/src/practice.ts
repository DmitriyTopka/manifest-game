/**
 * Practice wallet: lets a visitor play a real solo match on Sepolia without installing MetaMask.
 *
 * A throwaway key is created in this browser (localStorage) and exposed as window.ethereum, so the game code runs
 * exactly as it does with MetaMask: same contract, same transactions, same encrypted cargo. A small drip wallet,
 * whose key ships in this bundle on purpose, tops the throwaway key up with a little Sepolia test ETH.
 * Test ETH has no value; if the drip runs dry, the page points to MetaMask and to the replay instead.
 */
import { JsonRpcProvider, Wallet, formatEther, parseEther } from "ethers";

const KEY = "manifest.practiceKey";
const FLAG = "manifest.practice";
/** One match on Sepolia costs about 20M gas; at today's fees that is ~0.00002 ETH. This covers several matches. */
const DRIP = parseEther("0.0001");
const LOW = parseEther("0.00004");
const TIP = 1_000_000n; // 0.001 gwei, enough on Sepolia where the base fee is a few thousand wei

export const practiceOn = () => localStorage.getItem(FLAG) === "1";
export const setPractice = (on: boolean) => (on ? localStorage.setItem(FLAG, "1") : localStorage.removeItem(FLAG));

function burner(provider: JsonRpcProvider) {
  let k = localStorage.getItem(KEY);
  if (!k) {
    k = Wallet.createRandom().privateKey;
    localStorage.setItem(KEY, k);
  }
  return new Wallet(k, provider);
}

/** Fees follow the network, with a small tip, so a spike in the base fee does not leave a judge's move stuck. */
async function fees(provider: JsonRpcProvider) {
  const b = await provider.getBlock("latest");
  const base = b?.baseFeePerGas ?? 1_000_000_000n;
  return { maxFeePerGas: base * 2n + TIP, maxPriorityFeePerGas: TIP };
}

let wallet: Wallet | null = null;
let provider: JsonRpcProvider | null = null;

export function installPracticeWallet(rpc: string) {
  provider = new JsonRpcProvider(rpc, 11155111, { staticNetwork: true });
  wallet = burner(provider);
  const w = wallet;
  const p = provider;
  const request = async (args: { method: string; params?: unknown[] }) => {
    try {
      return await handle(args);
    } catch (e) {
      // Hand ethers an EIP-1193 shaped error, so the page shows the real reason instead of "could not coalesce error".
      const msg =
        (e as { shortMessage?: string; message?: string })?.shortMessage ?? (e as Error)?.message ?? String(e);
      throw Object.assign(new Error(msg), { code: -32603, data: { message: msg } });
    }
  };
  const handle = async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        return [w.address];
      case "eth_chainId":
        return "0xaa36a7";
      case "net_version":
        return "11155111";
      case "wallet_switchEthereumChain":
        return null;
      case "eth_sendTransaction": {
        const t = params[0] as Record<string, string>;
        const tx = await w.sendTransaction({ to: t.to, data: t.data, value: t.value ?? 0, ...(await fees(p)) });
        return tx.hash;
      }
      case "eth_signTypedData_v4": {
        const typed = JSON.parse(params[1] as string);
        delete typed.types.EIP712Domain;
        return w.signTypedData(typed.domain, typed.types, typed.message);
      }
      case "personal_sign":
        return w.signMessage(params[0] as string);
      default:
        return p.send(method, params as unknown[]);
    }
  };
  (window as unknown as { ethereum: unknown }).ethereum = {
    request,
    on: () => {},
    removeListener: () => {},
    isPracticeWallet: true,
  };
  return w.address;
}

/** Makes sure the practice wallet can pay for a match. Returns false if the drip is empty. */
export async function fundPractice(say: (t: string) => void): Promise<boolean> {
  if (!wallet || !provider) throw new Error("Practice wallet not installed");
  const have = await provider.getBalance(wallet.address);
  if (have >= LOW) return true;
  const dripKey = import.meta.env.VITE_DRIP_KEY as string | undefined;
  if (!dripKey) return false;
  const drip = new Wallet(dripKey, provider);
  const dripHas = await provider.getBalance(drip.address);
  if (dripHas < DRIP * 2n) return false;
  say("Loading free test gas into your practice wallet…");
  // Two visitors can hit the drip at once; a nonce clash is retried with a fresh nonce.
  for (let i = 0; i < 4; i++) {
    try {
      const tx = await drip.sendTransaction({ to: wallet.address, value: DRIP, ...(await fees(provider)) });
      await tx.wait();
      // The public RPC is load-balanced: a node that has not seen the drip yet would reject the first move for lack of
      // gas. Wait until the balance is visible before handing over.
      for (let j = 0; j < 15 && (await provider.getBalance(wallet.address)) < LOW; j++)
        await new Promise((r) => setTimeout(r, 2000));
      return true;
    } catch (e) {
      if (i === 3) throw e;
      await new Promise((r) => setTimeout(r, 2500 + Math.random() * 2500));
    }
  }
  return true;
}

export async function practiceBalance() {
  if (!wallet || !provider) return "0";
  return formatEther(await provider.getBalance(wallet.address));
}
