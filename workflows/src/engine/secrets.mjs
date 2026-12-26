// The credentials that the T3 server has in its environment, and what may show of them. A program can print one that it got,
// and its words reach the run's page, a session or GitHub. Plain Node, for the workflows and for the tools beside them.

// shortcut: a credential is known by the name of its variable; let the settings name more once one goes by another name.
const CREDENTIAL = /TOKEN|SECRET|PASSW|PASSPHRASE|CREDENTIAL|API_?KEY|(?:^|_)(?:KEY|PAT)(?:_|$)/i;
export const withoutCredentials = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => !CREDENTIAL.test(name)));
// The values of those in `env`. A shorter one is no secret, and a text without it would lose words of its own.
const SHORTEST = 6;
const credentialsIn = (env) => Object.entries(env)
  .filter(([name, value]) => CREDENTIAL.test(name) && value?.length >= SHORTEST).map(([, value]) => value);

// A secret as a program can print it: plain, in JSON, and in an address.
const formsOf = (secret) => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)];
// Every form of these secrets, the longest first, since one can be a part of another.
export const allForms = (secrets) => [...new Set(secrets.filter(Boolean).flatMap(formsOf))].sort((a, b) => b.length - a.length);
export const hide = (text, secrets, by = "[secret]") => allForms(secrets).reduce((all, form) => all.replaceAll(form, by), text);
// What a program that had the environment `env` said, as a person may read it. The address of a remote can hold a password too.
export const forPeople = (text, env = process.env) => hide(text, credentialsIn(env)).replace(/\/\/[^/@\s]+@/g, "//");
