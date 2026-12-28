// The credentials that the T3 server has in its environment, and what may show of them. A program can print one that it got,
// and its words reach the run's page, a session or GitHub. Without T3's globals, for the workflows and for the tools beside them.

import { createWriteStream } from "node:fs";
import { rename } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

// shortcut: a credential is known by the name of its variable; let the settings name more once one goes by another name.
const CREDENTIAL = /TOKEN|SECRET|PASSW|PASSPHRASE|CREDENTIAL|API_?KEY|(?:^|_)(?:KEY|PAT)(?:_|$)/i;
export const withoutCredentials = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => !CREDENTIAL.test(name)));
// A value shorter than this is no secret, and a text without it would lose words of its own.
const SHORTEST = 6;
const credentialsIn = (env) => Object.entries(env).filter(([name]) => CREDENTIAL.test(name)).map(([, value]) => value);

// A secret as a program can print it: plain, in JSON, and in an address.
const formsOf = (secret) => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)];
// Every form of these secrets, the longest first, since one can be a part of another.
const allForms = (secrets) => [...new Set(secrets.filter((secret) => secret?.length >= SHORTEST).flatMap(formsOf))].sort((a, b) => b.length - a.length);
export const hide = (text, secrets, by = "[secret]") => allForms(secrets).reduce((all, form) => all.replaceAll(form, by), text);
// What a program that had the environment `env` said, as a person may read it. The address of a remote can hold a password too.
export const forPeople = (text, env = process.env) => hide(text, credentialsIn(env)).replace(/\/\/[^/@\s]+@/g, "//");

// Writes what comes from `from` to the file `to` without these secrets. One can lie across two chunks. The text goes byte by
// byte, as it may have any encoding. The file is there once it is whole.
export const withhold = async (from, to, secrets) => {
  const forms = allForms(secrets).map((form) => Buffer.from(form).toString("latin1")).sort((a, b) => b.length - a.length);
  const longest = forms[0]?.length ?? 1;
  await pipeline(from, async function* (chunks) {
    let rest = "";
    for await (const chunk of chunks) {
      const text = forms.reduce((all, form) => all.replaceAll(form, "[secret]"), rest + chunk.toString("latin1"));
      const end = Math.max(0, text.length - longest + 1);
      yield Buffer.from(text.slice(0, end), "latin1");
      rest = text.slice(end);
    }
    yield Buffer.from(rest, "latin1");
  }, createWriteStream(`${to}.new`, { mode: 0o600 }));
  await rename(`${to}.new`, to);
};

// What a program printed as JSON. The error of the parser quotes the text, so a person gets the first line as they may read it.
export const parsed = (what, text) => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} answered with something else than JSON: ${forPeople(text).trim().split("\n")[0].slice(0, 200)}`);
  }
};
