// The SSH key that `commands.identity` of the settings names. It seals what only the owner's T3 may read again. It signs
// what a T3 without the store has to recognize as the workflows' own.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tryPromise } from "../engine/step.mjs";

const NAME = "t3-workflows"; // of the signer, and the namespace that keeps a signature from counting elsewhere

// Plaintext goes through pipes only. Never put it in arguments, a public error or a GitHub reply. `refused`: the answer
// for a program that ran and said no.
const pipe = (file, args, input, refused) => new Promise((resolve, reject) => {
  const child = execFile(file, args, { encoding: "buffer", timeout: 15_000 }, (error, stdout) => {
    if (!error) return resolve(stdout);
    if (refused !== undefined && typeof error.code === "number" && !error.killed) return resolve(refused);
    reject(new Error(`${file} cannot use the SSH key commands.identity names in the settings. Check the key, and that age and ssh-keygen are installed.`));
  });
  child.stdin.on("error", () => {}); // the exit code tells
  child.stdin.end(input);
});
const publicKey = async (identity) => (await pipe("ssh-keygen", ["-y", "-P", "", "-f", identity])).toString().trim();

// `about` binds a sealed value to what it was sealed for, so that it opens nowhere else.
export const seal = (identity, about, value) => tryPromise(async () =>
  (await pipe("age", ["-r", await publicKey(identity)], JSON.stringify({ for: about, value }))).toString("base64"));
export const unseal = (identity, about, sealed) => tryPromise(async () => {
  if (!identity) throw new Error("Sealed input needs commands.identity in the settings");
  const data = await pipe("age", ["-d", "-i", identity], Buffer.from(sealed, "base64"));
  let record;
  try {
    record = JSON.parse(data);
  } catch (cause) {
    throw new Error("Unreadable sealed input", { cause });
  }
  if (record?.for !== about) throw new Error("Sealed input belongs to a different issue or run");
  return record.value;
});

// Signatures of OpenSSH, as the base64 between the lines that frame them.
export const sign = (identity, text) => tryPromise(async () => {
  const framed = (await pipe("ssh-keygen", ["-Y", "sign", "-q", "-n", NAME, "-f", identity], text)).toString();
  return framed.replace(/-----[^\n]+-----|\s/g, "");
});
// `signed(text, signature)` for the key `identity`.
export const verifier = (identity) => {
  let key;
  return (text, signature) => tryPromise(async () => {
    key ??= await publicKey(identity);
    const folder = await mkdtemp(join(tmpdir(), "t3-signature-"));
    try {
      const signers = join(folder, "signers");
      const file = join(folder, "signature");
      await writeFile(signers, `${NAME} ${key}\n`);
      await writeFile(file, `-----BEGIN SSH SIGNATURE-----\n${signature.replace(/.{70}/g, "$&\n")}\n-----END SSH SIGNATURE-----\n`);
      return await pipe("ssh-keygen", ["-Y", "verify", "-q", "-f", signers, "-I", NAME, "-n", NAME, "-s", file], text, null) !== null;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
};
