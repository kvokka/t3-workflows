// How a program of bin/ starts. It works in the projects of other people. A plain `bun` executes the `preload` of the bunfig.toml it finds there and
// loads the .env. A project could then change its own review, or give a program a token.
import { fileURLToPath } from "node:url";

export const BUN_FLAGS = ["--config=/dev/null", "--no-env-file"];
export const toolPath = (name) => fileURLToPath(new URL(`../../bin/${name}`, import.meta.url));
