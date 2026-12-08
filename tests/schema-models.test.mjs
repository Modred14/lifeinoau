// tests/schema-models.test.mjs
// Every Prisma model the code calls (db.voucher.findMany, tx.savingsAccount.update ...) must exist in prisma/schema.prisma.
// A stale schema pasted over the real one deletes models, and every phone app whose API touches one of them stops loading. This test catches that.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schema = fs.readFileSync(path.join(root, "prisma/schema.prisma"), "utf8");
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const models = new Set([...schema.matchAll(/^model\s+(\w+)/gm)].map((m) => lower(m[1])));

const skip = new Set(["node_modules", ".git", ".next", "tests", ".tmp"]);
const walk = (dir, out = []) => {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(f.name)) continue;
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p, out);
    else if (/\.(js|mjs)$/.test(f.name)) out.push(p);
  }
  return out;
};

const call = /\b(?:db|tx|prisma|client|d)\.(\w+)\.(?:findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|create|createMany|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy)\b/g;
const used = new Map();
for (const dir of ["lib", "src", "components", "realtime"]) {
  const d = path.join(root, dir);
  if (!fs.existsSync(d)) continue;
  for (const f of walk(d)) for (const m of fs.readFileSync(f, "utf8").matchAll(call)) {
    if (!used.has(m[1])) used.set(m[1], new Set());
    used.get(m[1]).add(path.relative(root, f));
  }
}

const open = (schema.match(/\{/g) || []).length, close = (schema.match(/\}/g) || []).length;
if (open !== close) { console.error(`FAIL schema braces are unbalanced (${open} open, ${close} closed)`); process.exit(1); }

const missing = [...used].filter(([m]) => !models.has(m));
if (missing.length) {
  console.error(`FAIL ${missing.length} model(s) used in code are missing from prisma/schema.prisma:`);
  for (const [m, files] of missing) console.error(`  ${m}  <- ${[...files].slice(0, 3).join(", ")}`);
  process.exit(1);
}
console.log(`OK   all ${used.size} models used in code exist in prisma/schema.prisma (${models.size} models in the schema)`);
