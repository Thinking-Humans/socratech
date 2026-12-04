/**
 * Baseline latency/cost report for background artifact jobs (labs plan,
 * phase 0). Read-only: summarizes finished job records per kind so the
 * labs plugin can be compared against the demo/visual builders it replaces.
 *
 *   npx tsx scripts/job-metrics.ts [data-dir]
 *
 * data-dir defaults to $LH_DATA_DIR. Duration is createdAt → updatedAt, an
 * upper bound: updatedAt also moves when the result is delivered.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { JobRecord } from "../src/core/contracts.ts";
import { jobCost } from "../src/server/pricing.ts";

const dataDir = process.argv[2] ?? process.env.LH_DATA_DIR;
if (!dataDir) {
	console.error("Usage: npx tsx scripts/job-metrics.ts <data-dir>   (or set LH_DATA_DIR)");
	process.exit(1);
}
const jobsDir = path.join(dataDir, "jobs");

const jobs: JobRecord[] = [];
for (const name of fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir) : []) {
	if (!name.endsWith(".json")) continue;
	try {
		jobs.push(JSON.parse(fs.readFileSync(path.join(jobsDir, name), "utf8")) as JobRecord);
	} catch {
		// Unreadable or partially written record: skip, never repair.
	}
}

function quantile(values: number[], q: number): number | undefined {
	if (!values.length) return undefined;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}
const fmt = (value: number | undefined, digits = 0) => (value === undefined ? "—" : value.toFixed(digits));

const byKind = new Map<string, JobRecord[]>();
for (const job of jobs) byKind.set(job.kind, [...(byKind.get(job.kind) ?? []), job]);

if (!jobs.length) console.log(`No job records in ${jobsDir}. Run some lessons that dispatch demo/visual jobs, then re-run.`);
for (const [kind, list] of [...byKind].sort()) {
	const done = list.filter(job => job.status === "done");
	const seconds = done.map(job => (Date.parse(job.updatedAt) - Date.parse(job.createdAt)) / 1000).filter(Number.isFinite);
	const steps = done.flatMap(job => (job.usage ? [job.usage.steps] : []));
	const input = done.flatMap(job => (job.usage?.inputTokens !== undefined ? [job.usage.inputTokens] : []));
	const output = done.flatMap(job => (job.usage?.outputTokens !== undefined ? [job.usage.outputTokens] : []));
	const costs = done.flatMap(job => {
		const cost = jobCost(job);
		return cost === null ? [] : [cost];
	});
	const statuses = [...new Set(list.map(job => job.status))].map(status => `${status}=${list.filter(job => job.status === status).length}`).join(" ");
	console.log(`\n${kind}  (${statuses})`);
	console.log(`  seconds        median ${fmt(quantile(seconds, 0.5))}   p90 ${fmt(quantile(seconds, 0.9))}`);
	console.log(`  model calls    median ${fmt(quantile(steps, 0.5))}   p90 ${fmt(quantile(steps, 0.9))}`);
	console.log(`  input tokens   median ${fmt(quantile(input, 0.5))}   p90 ${fmt(quantile(input, 0.9))}`);
	console.log(`  output tokens  median ${fmt(quantile(output, 0.5))}   p90 ${fmt(quantile(output, 0.9))}`);
	console.log(`  cost USD       median ${fmt(quantile(costs, 0.5), 4)}   p90 ${fmt(quantile(costs, 0.9), 4)}   (${costs.length}/${done.length} priced)`);
}
