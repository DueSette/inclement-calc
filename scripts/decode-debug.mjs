// Turns the calc's debug string (the {} button next to "i") back into JSON.
// Usage: node scripts/decode-debug.mjs 'ICDBG1....'   (or pipe it on stdin)
import { inflateRawSync } from "node:zlib";
import { readFileSync } from "node:fs";

const input = (process.argv[2] ?? readFileSync(0, "utf8")).trim();
if (!input.startsWith("ICDBG1.")) throw new Error("Not a debug string (it should start with ICDBG1.)");
const b64 = input.slice(7).replace(/-/g, "+").replace(/_/g, "/");
const json = inflateRawSync(Buffer.from(b64, "base64")).toString("utf8");
console.log(JSON.stringify(JSON.parse(json), null, 2));
