// The game data is downloaded and generated locally and never committed (data-source/ is git-ignored).
// Stop early with a clear message when it is missing.
import { existsSync } from "node:fs";

const needed = "data-source/generated/inclement/meta.json";
if (!existsSync(needed)) {
  console.error(`Missing ${needed}.\nRun: npm run data:download && npm run data:build`);
  process.exit(1);
}
