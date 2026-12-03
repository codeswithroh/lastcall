import type { Address } from "viem";

/** Live testnet deployment. Mirrors contracts/deployments/testnet.json. */
export const TESTNET = {
  base: {
    chainId: 84532,
    rpc: "https://sepolia.base.org",
    explorer: "https://sepolia.basescan.org",
    demoFeed: "0xee1a5B5cacDb700e05f37e4B3ee70aEedA3aC630" as Address,
    benchFeed: "0x640Ff1D8343cb0DF03B657cA6Ab679BdD85e77Ee" as Address,
    chainlinkEthUsd: "0xa24A68DD788e1D7eb4CA517765CFb2b7e217e7a3" as Address,
    chainlinkEthUsdProxy: "0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1" as Address,
  },
  lasna: {
    chainId: 5318007,
    rpc: "https://lasna-rpc.rnk.dev/",
    explorer: "https://lasna.reactscan.net",
    resolver: "0xe7EB5fBc393c49162f2Bc4a0dE14622AE622504B" as Address,
    autopilot: "0x1Fe06D3D41c3c9C172580d91742949B0D718b563" as Address,
  },
  unichain: {
    chainId: 1301,
    rpc: "https://sepolia.unichain.org",
    explorer: "https://sepolia.uniscan.xyz",
    hub: "0x4814c84150eF734AC9d2Df3567001811F7EaA524" as Address,
    ctf: "0x1eCE5c961BB5E6Ba7CAFce0C5Dea8F5FDD158471" as Address,
    tusd: "0xee1a5B5cacDb700e05f37e4B3ee70aEedA3aC630" as Address,
    autopilotMaker: "0x773Ece73f55aE23a0789cD0BE432f9Cd84146D2F" as Address,
  },
} as const;

export type Deployments = typeof TESTNET;
