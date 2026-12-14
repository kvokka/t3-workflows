// The language of what the owner reads as an agent wrote it (~/.t3/README.md, "The owner's language"). chezmoi writes
// it into `lib/` from its data. A tree without that file, such as the source checkout, has English.
import { readFile } from "node:fs/promises";

export const ownerLanguage = (folder) => readFile(new URL("../lib/owner-language.txt", folder), "utf8")
  .then((text) => text.trim() || "English", (error) => error.code === "ENOENT" ? "English" : Promise.reject(error));
