import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  http,
  type Abi,
  type Address,
  type Chain,
  type EIP1193Provider,
} from "viem";
import { baseSepolia, unichainSepolia } from "viem/chains";
import hubAbi from "../abi/hub.json";
import resolverAbi from "../abi/resolver.json";
import feedAbi from "../abi/feed.json";
import usdAbi from "../abi/usd.json";
import ctfAbi from "../abi/ctf.json";
import autopilotAbi from "../abi/autopilot.json";
import makerAbi from "../abi/maker.json";
import deployments from "../data/deployments.json";

export const lasna = defineChain({
  id: 5318007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: ["https://lasna-rpc.rnk.dev/"] } },
  blockExplorers: { default: { name: "Reactscan", url: "https://lasna.reactscan.net" } },
});

export const ABI = {
  hub: hubAbi as Abi,
  resolver: resolverAbi as Abi,
  feed: feedAbi as Abi,
  usd: usdAbi as Abi,
  ctf: ctfAbi as Abi,
  autopilot: autopilotAbi as Abi,
  maker: makerAbi as Abi,
};

type Deployments = {
  lasna: { resolver: Address; autopilot?: Address };
  unichain: { hub: Address; ctf: Address; tusd: Address; autopilotMaker?: Address };
  base: { demoFeed: Address; chainlinkEthUsd?: Address; chainlinkEthUsdProxy?: Address };
} | null;

export const DEP = deployments as Deployments;
export const deployed = DEP !== null;

export const pub = {
  base: createPublicClient({ chain: baseSepolia, batch: { multicall: { wait: 40 } }, transport: http("https://sepolia.base.org", { batch: { batchSize: 50, wait: 30 } }) }),
  uni: createPublicClient({ chain: unichainSepolia, batch: { multicall: { wait: 40 } }, transport: http("https://sepolia.unichain.org", { batch: { batchSize: 50, wait: 30 } }) }),
  lasna: createPublicClient({ chain: lasna, transport: http("https://lasna-rpc.rnk.dev/", { batch: { batchSize: 50, wait: 30 } }) }),
};

export const CHAINS = {
  base: { chain: baseSepolia, label: "Base Sepolia", short: "Base", color: "var(--c-base)", explorer: "https://sepolia.basescan.org" },
  lasna: { chain: lasna, label: "Reactive Lasna", short: "Reactive", color: "var(--c-reactive)", explorer: "https://lasna.reactscan.net" },
  uni: { chain: unichainSepolia, label: "Unichain Sepolia", short: "Unichain", color: "var(--c-uni)", explorer: "https://sepolia.uniscan.xyz" },
} as const;
export type ChainKey = keyof typeof CHAINS;

export const txUrl = (c: ChainKey, h?: string) => (h ? `${CHAINS[c].explorer}/tx/${h}` : undefined);
export const addrUrl = (c: ChainKey, a?: string) => (a ? `${CHAINS[c].explorer}/address/${a}` : undefined);

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export async function connectWallet(): Promise<Address> {
  if (!window.ethereum) throw new Error("No browser wallet found. Install MetaMask or Rabby.");
  const [a] = (await window.ethereum.request({ method: "eth_requestAccounts" })) as Address[];
  return a;
}

export async function walletOn(chain: Chain) {
  if (!window.ethereum) throw new Error("No browser wallet found.");
  const hex = `0x${chain.id.toString(16)}` as const;
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (e) {
    if ((e as { code?: number }).code === 4902) {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: hex,
            chainName: chain.name,
            nativeCurrency: chain.nativeCurrency,
            rpcUrls: chain.rpcUrls.default.http,
            blockExplorerUrls: chain.blockExplorers ? [chain.blockExplorers.default.url] : [],
          },
        ],
      });
    } else throw e;
  }
  const [account] = (await window.ethereum.request({ method: "eth_requestAccounts" })) as Address[];
  return createWalletClient({ account, chain, transport: custom(window.ethereum) });
}
