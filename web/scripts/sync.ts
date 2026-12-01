// Copies ABIs, deployment addresses and benchmark results into the web app.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
const R = resolve(import.meta.dir, "../..");
const W = resolve(import.meta.dir, "../src");
const abi = (f: string, n: string) => JSON.parse(readFileSync(resolve(R, "contracts/out", f, `${n}.json`), "utf8")).abi;
writeFileSync(resolve(W, "abi/hub.json"), JSON.stringify(abi("LastcallHub.sol", "LastcallHub")));
writeFileSync(resolve(W, "abi/resolver.json"), JSON.stringify(abi("LastcallResolver.sol", "LastcallResolver")));
writeFileSync(resolve(W, "abi/feed.json"), JSON.stringify(abi("DemoFeed.sol", "DemoFeed")));
writeFileSync(resolve(W, "abi/usd.json"), JSON.stringify(abi("TestUSD.sol", "TestUSD")));
writeFileSync(resolve(W, "abi/autopilot.json"), JSON.stringify(abi("LastcallAutopilot.sol", "LastcallAutopilot")));
writeFileSync(resolve(W, "abi/maker.json"), JSON.stringify(abi("AutopilotMaker.sol", "AutopilotMaker")));
writeFileSync(resolve(W, "abi/ctf.json"), JSON.stringify(abi("ConditionalTokens.sol", "ConditionalTokens")));
const dep = resolve(R, "contracts/deployments/testnet.json");
writeFileSync(resolve(W, "data/deployments.json"), existsSync(dep) ? readFileSync(dep, "utf8") : "null");
const runs = resolve(R, "results/runs.jsonl");
const rows = existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
writeFileSync(resolve(W, "data/runs.json"), JSON.stringify(rows));
console.log(`synced abis, deployments=${existsSync(dep)}, runs=${rows.length}`);
