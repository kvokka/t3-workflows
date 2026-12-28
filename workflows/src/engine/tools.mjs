// The path of a program of bin/. Start it by that path alone. It works in the projects of other people, and the options in its first line keep Bun from the
// `preload` of the bunfig.toml and from the .env it finds there. A project could otherwise change its own review, or give a program a token.
import { fileURLToPath } from "node:url";

export const toolPath = (name) => fileURLToPath(new URL(`../../bin/${name}`, import.meta.url));
