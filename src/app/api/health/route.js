// src/app/api/health/route.js
// Open https://YOUR-SITE/api/health in a browser to see exactly why login or sign up says "Something went wrong".
// It reports only ok/FAIL per check (never a secret or a connection string). Delete this file once everything shows "ok".
import { PrismaClient } from "@prisma/client";
export const dynamic = "force-dynamic";
const db = (globalThis.db ??= new PrismaClient({ transactionOptions: { maxWait: 15_000, timeout: 60_000 } }));

const why = (e) => {
  const code = e?.code ?? e?.name ?? "error";
  const meta = (code === "P2021" || code === "P2022") && e?.meta ? " " + JSON.stringify({ table: e.meta.table, column: e.meta.column }) : "";
  const hint =
    code === "P2021" || code === "P2022" ? " (the database is behind the code: run `npx prisma migrate deploy` against the production database)"
    : code === "P1001" || code === "P1002" ? " (cannot reach the database: check DATABASE_URL)"
    : code === "P1000" ? " (database login failed: check the user and password in DATABASE_URL)"
    : /did not initialize|generate/i.test(e?.message ?? "") ? " (Prisma client was not generated: the build must run `prisma generate`)"
    : "";
  return `FAIL ${code}${meta}${hint}`;
};

export async function GET() {
  const checks = {};
  const s = process.env.SESSION_SECRET;
  checks.SESSION_SECRET = !s ? "FAIL missing: add it in Vercel > Settings > Environment Variables, then redeploy" : s.length < 32 ? `FAIL only ${s.length} characters, it needs 32 or more` : "ok";
  checks.DATABASE_URL = process.env.DATABASE_URL ? "ok" : "FAIL missing";
  checks.DIRECT_URL = process.env.DIRECT_URL ? "ok" : "missing (only needed for migrations)";
  const run = async (name, fn) => { try { await fn(); checks[name] = "ok"; } catch (e) { checks[name] = why(e); } };
  await run("database connection", () => db.$queryRaw`SELECT 1`);
  await run("User table and columns", () => db.user.findFirst({ select: { id: true, email: true, passwordHash: true, role: true, status: true, statusUntil: true, statusReason: true, lastLoginAt: true, lastActiveAt: true, loginCount: true } }));
  await run("RateLimit table (login needs it)", () => db.$queryRaw`SELECT "key","windowStart","count" FROM "RateLimit" LIMIT 1`);
  await run("Character table", () => db.character.findFirst({ select: { id: true } }));
  const ok = Object.values(checks).every((v) => !String(v).startsWith("FAIL"));
  return Response.json({ ok, checks }, { status: ok ? 200 : 500, headers: { "Cache-Control": "no-store" } });
}
