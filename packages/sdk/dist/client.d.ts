import { type Chain, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { type Deployments } from "./deployments.js";
import { type Spec } from "./spec.js";
export declare const lasna: Chain;
export type Outcome = "YES" | "NO";
export type Status = "Open" | "Closed" | "Resolved";
export type Market = {
    id: number;
    question?: string;
    rule: string;
    status: Status;
    outcome?: Outcome;
    deadline: number;
    createdAt: number;
    resolvedAt: number;
    orderDelay: number;
    yesPrice: number;
    noPrice: number;
    liquidity: number;
    pool: {
        yes: bigint;
        no: bigint;
        lpSupply: bigint;
        feePool: bigint;
    };
    spec: Spec;
    resolution?: {
        originChainId: number;
        originTxHash: Hex;
        originLogIndex: number;
        originBlock: number;
    };
    yesId: bigint;
    noId: bigint;
    conditionId: Hex;
};
export type HubEvent = {
    type: "MarketCreated";
    marketId: number;
    creator: Address;
    question: string;
    block: bigint;
    tx: Hex;
} | {
    type: "Trade";
    marketId: number;
    trader: Address;
    outcome: Outcome;
    isBuy: boolean;
    collateral: number;
    shares: number;
    yesPrice: number;
    block: bigint;
    tx: Hex;
} | {
    type: "OrderQueued";
    marketId: number;
    orderId: number;
    trader: Address;
    outcome: Outcome;
    isBuy: boolean;
    amount: number;
    executableAt: number;
    block: bigint;
    tx: Hex;
} | {
    type: "OrderFilled";
    marketId: number;
    orderId: number;
    amountOut: number;
    block: bigint;
    tx: Hex;
} | {
    type: "OrderRefunded";
    marketId: number;
    orderId: number;
    reason: "answer landed first" | "deadline passed" | "slippage" | "unknown";
    block: bigint;
    tx: Hex;
} | {
    type: "MarketResolved";
    marketId: number;
    outcome: Outcome;
    originTxHash: Hex;
    block: bigint;
    tx: Hex;
};
export type Check = {
    label: string;
    ok: boolean | null;
    got?: string;
    want?: string;
    tx?: {
        chain: "base" | "lasna" | "unichain";
        hash: Hex;
    };
};
export type Explanation = {
    marketId: number;
    outcome?: Outcome;
    verdict: "verified" | "failed" | "incomplete" | "open";
    checks: Check[];
    txs: {
        origin?: Hex;
        reactive?: Hex;
        callback?: Hex;
    };
};
export type LastcallOptions = {
    /** Wallet on Unichain Sepolia for writes. Reads work without it. */
    wallet?: WalletClient;
    rpc?: {
        base?: string;
        unichain?: string;
        lasna?: string;
    };
    deployments?: Deployments;
};
export type Clients = {
    unichain: PublicClient;
    base: PublicClient;
    lasna: PublicClient;
};
export declare function createLastcall(opts?: LastcallOptions): {
    deployments: {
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
    clients: Clients;
    marketCount: () => Promise<number>;
    getMarket: (id: number, o?: {
        question?: boolean;
    }) => Promise<Market>;
    listMarkets: (o?: {
        limit?: number;
        status?: Status;
        questions?: boolean;
    }) => Promise<Market[]>;
    quoteBuy: (id: number, outcome: Outcome, amount: number | bigint) => Promise<{
        amountIn: number;
        shares: number;
        avgPrice: number;
        payoutIfWin: number;
    }>;
    quoteSell: (id: number, outcome: Outcome, shares: number | bigint) => Promise<{
        sharesIn: number;
        tusdOut: number;
    }>;
    buy: (id: number, outcome: Outcome, amount: number | bigint, o?: {
        slippageBps?: number;
    }) => Promise<{
        hash: `0x${string}`;
        queued: true;
        orderId: number;
        executableAt: number;
        shares?: undefined;
    } | {
        hash: `0x${string}`;
        queued: false;
        shares: number;
        orderId?: undefined;
        executableAt?: undefined;
    }>;
    sell: (id: number, outcome: Outcome, shares: number | bigint, o?: {
        slippageBps?: number;
    }) => Promise<{
        hash: `0x${string}`;
        orderId: number | undefined;
        executableAt: number | undefined;
    }>;
    settle: (orderId: number) => Promise<{
        hash: `0x${string}`;
        filled: boolean;
        refundReason: "answer landed first" | "deadline passed" | "slippage" | "unknown" | undefined;
    }>;
    redeem: (id: number) => Promise<{
        hash: `0x${string}`;
    }>;
    createMarket: (p: {
        spec: Spec;
        deadline: Date | number;
        liquidity: number | bigint;
        orderDelay?: number;
        question: string;
    }) => Promise<{
        hash: `0x${string}`;
        id: number;
    }>;
    faucet: () => Promise<{
        hash: `0x${string}`;
        amount: number;
    }>;
    balances: (owner: Address, marketId?: number) => Promise<{
        tusd: number;
        yes?: undefined;
        no?: undefined;
    } | {
        tusd: number;
        yes: number;
        no: number;
    }>;
    events: (fromBlock: bigint, toBlock: bigint, marketId?: number) => Promise<HubEvent[]>;
    watch: (onEvent: (e: HubEvent) => void, o?: {
        marketId?: number;
        pollMs?: number;
        fromBlock?: bigint;
        onError?: (e: Error) => void;
    }) => () => void;
    explainResolution: (id: number, o?: {
        scan?: boolean;
    }) => Promise<Explanation>;
};
export type Lastcall = ReturnType<typeof createLastcall>;
