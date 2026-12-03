import type { Address } from "viem";
/** Live testnet deployment. Mirrors contracts/deployments/testnet.json. */
export declare const TESTNET: {
    readonly base: {
        readonly chainId: 84532;
        readonly rpc: "https://sepolia.base.org";
        readonly explorer: "https://sepolia.basescan.org";
        readonly demoFeed: Address;
        readonly benchFeed: Address;
        readonly chainlinkEthUsd: Address;
        readonly chainlinkEthUsdProxy: Address;
    };
    readonly lasna: {
        readonly chainId: 5318007;
        readonly rpc: "https://lasna-rpc.rnk.dev/";
        readonly explorer: "https://lasna.reactscan.net";
        readonly resolver: Address;
        readonly autopilot: Address;
    };
    readonly unichain: {
        readonly chainId: 1301;
        readonly rpc: "https://sepolia.unichain.org";
        readonly explorer: "https://sepolia.uniscan.xyz";
        readonly hub: Address;
        readonly ctf: Address;
        readonly tusd: Address;
        readonly autopilotMaker: Address;
    };
};
export type Deployments = typeof TESTNET;
