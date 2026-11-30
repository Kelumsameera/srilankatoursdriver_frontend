import { validateEmailEnvironment } from "../src/lib/email/env";

const production = process.argv.includes("--production");
const requireGoogle = process.argv.includes("--google");
const report = validateEmailEnvironment({ production, requireGoogle, requireMongo: true, requireEncryption: true });
console.log(JSON.stringify(report, null, 2));
if (!report.ok) process.exit(1);
