// Takes the Git variables of the caller out of this process. A hook of Git names the index and the folder of its own repository to all that it
// starts, and every Git command of a test would then work there.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
