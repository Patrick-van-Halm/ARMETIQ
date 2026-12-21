import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// Node's JS walker stats C:\ and each private ancestor. The native resolver opens
// the requested file directly, still subject to the AppContainer access check.
const native = fs.realpathSync.native;
fs.realpathSync = Object.assign((...args) => native(...args), { native });
syncBuiltinESMExports();
