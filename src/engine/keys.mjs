// The keys under which runs start each other. T3 takes the same key for the same run, and a person can give a run of theirs
// any. So the key of such a start says what the run is for and ends in a random word, which the store has before the start.
import { randomUUID } from "node:crypto";

export const uniqueKey = (key) => `${key}~${randomUUID()}`;
// What the run is for.
export const plainKey = (key = "") => key.replace(/~[^~/]*$/, "");
// Every run of a program carries this tag.
export const tagOf = (id) => `program-${id}`;
