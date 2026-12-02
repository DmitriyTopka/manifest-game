/**
 * Development-only injected wallet for testing the game screens without MetaMask.
 * Loaded only when import.meta.env.DEV is true and VITE_DEV_MNEMONIC is set in web/.env.local (gitignored).
 * Never part of a production build.
 */
import { HDNodeWallet, JsonRpcProvider } from "ethers";

export function installDevWallet(mnemonic: string, rpc: string) {
  const provider = new JsonRpcProvider(rpc, 11155111, { staticNetwork: true });
  // `?dev=1` picks the second account of the test seed, so a duel can be tested in two tabs.
  const idx = Number(new URLSearchParams(location.search).get("dev") ?? 0);
  const wallet = HDNodeWallet.fromPhrase(mnemonic, undefined, `m/44'/60'/0'/0/${idx}`).connect(provider);
  const request = async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        return [wallet.address];
      case "eth_chainId":
        return "0xaa36a7";
      case "net_version":
        return "11155111";
      case "wallet_switchEthereumChain":
        return null;
      case "eth_sendTransaction": {
        const t = params[0] as Record<string, string>;
        // Sepolia's base fee is a few wei; ethers' default 1 gwei tip would burn the test ETH 1000x faster.
        const tx = await wallet.sendTransaction({
          to: t.to,
          data: t.data,
          value: t.value ?? 0,
          maxFeePerGas: 100_000_000n,
          maxPriorityFeePerGas: 1_000_000n,
        });
        return tx.hash;
      }
      case "eth_signTypedData_v4": {
        const typed = JSON.parse(params[1] as string);
        delete typed.types.EIP712Domain;
        return wallet.signTypedData(typed.domain, typed.types, typed.message);
      }
      case "personal_sign":
        return wallet.signMessage(params[0] as string);
      default:
        return provider.send(method, params as unknown[]);
    }
  };
  (window as unknown as { ethereum: unknown }).ethereum = {
    request,
    on: () => {},
    removeListener: () => {},
    isDevWallet: true,
  };
}
