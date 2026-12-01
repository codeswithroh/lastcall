import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  type Abi,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, unichainSepolia } from "viem/chains";

const ROOT = resolve(import.meta.dir, "../..");

// Load the repo-root .env without printing anything from it.
for (const line of readFileSync(resolve(ROOT, ".env"), "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

export const lasna = defineChain({
  id: 5318007,
  name: "Reactive Lasna",
  nativeCurrency: { name: "lREACT", symbol: "lREACT", decimals: 18 },
  rpcUrls: { default: { http: [process.env.LASNA_RPC || "https://lasna-rpc.rnk.dev/"] } },
  blockExplorers: { default: { name: "Reactscan", url: "https://lasna.reactscan.net" } },
});

const pk = process.env.PRIVATE_KEY as Hex;
if (!pk) throw new Error("PRIVATE_KEY missing in .env");
export const deployer = privateKeyToAccount(pk);
/** A second testnet account derived from the deployer key, used only as the sniper. */
export const sniper = privateKeyToAccount(keccak256(`${pk}736e69706572` as Hex));

export const base = {
  pub: createPublicClient({ chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC) }),
  wallet: createWalletClient({ account: deployer, chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC) }),
};
export const uni = {
  pub: createPublicClient({ chain: unichainSepolia, transport: http(process.env.UNICHAIN_SEPOLIA_RPC) }),
  wallet: createWalletClient({ account: deployer, chain: unichainSepolia, transport: http(process.env.UNICHAIN_SEPOLIA_RPC) }),
  sniper: createWalletClient({ account: sniper, chain: unichainSepolia, transport: http(process.env.UNICHAIN_SEPOLIA_RPC) }),
};
export const rnk = {
  pub: createPublicClient({ chain: lasna, transport: http(lasna.rpcUrls.default.http[0]) }),
};

function abi(file: string, name: string): Abi {
  const p = resolve(ROOT, "contracts/out", file, `${name}.json`);
  return JSON.parse(readFileSync(p, "utf8")).abi as Abi;
}
export const abis = {
  hub: abi("LastcallHub.sol", "LastcallHub"),
  resolver: abi("LastcallResolver.sol", "LastcallResolver"),
  feed: abi("DemoFeed.sol", "DemoFeed"),
  usd: abi("TestUSD.sol", "TestUSD"),
  ctf: abi("ConditionalTokens.sol", "ConditionalTokens"),
};

const depPath = resolve(ROOT, "contracts/deployments/testnet.json");
export const dep = existsSync(depPath)
  ? (JSON.parse(readFileSync(depPath, "utf8")) as {
      lasna: { resolver: Hex };
      unichain: { hub: Hex; ctf: Hex; tusd: Hex };
      base: { demoFeed: Hex; benchFeed: Hex };
    })
  : (undefined as never);

export const RESULTS = resolve(ROOT, "results");
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const now = () => Date.now();
