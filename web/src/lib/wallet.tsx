import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { erc20Abi, type Address } from "viem";
import { DEP, connectWallet, pub } from "./chain";

type W = { account: Address | null; tusd?: number; connect: () => Promise<void>; refresh: () => void };
const Wallet = createContext<W>({ account: null, connect: async () => {}, refresh: () => {} });
export const useWallet = () => useContext(Wallet);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Address | null>(null);
  const [tusd, setTusd] = useState<number>();
  const [n, setN] = useState(0);
  useEffect(() => {
    window.ethereum
      ?.request({ method: "eth_accounts" })
      .then((a) => setAccount(((a as Address[])[0] as Address) ?? null))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!account || !DEP) return;
    pub.uni
      .readContract({ address: DEP.unichain.tusd, abi: erc20Abi, functionName: "balanceOf", args: [account] })
      .then((b) => setTusd(Number(b) / 1e6))
      .catch(() => {});
  }, [account, n]);
  const v: W = {
    account,
    tusd,
    connect: async () => setAccount(await connectWallet()),
    refresh: () => setN((x) => x + 1),
  };
  return <Wallet.Provider value={v}>{children}</Wallet.Provider>;
}

export function useNow(ms = 1000) {
  const [n, set] = useState(Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => set(Date.now() / 1000), ms);
    return () => clearInterval(t);
  }, [ms]);
  return n;
}

export const ago = (t: number, now: number) => {
  const s = Math.max(0, Math.floor(now - t));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
export const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
