// T3 numbers pool entries in execution order. Take them only in a loop's sequential body.
// Parallel steps use local limits and every CI command also takes a server-wide file lock.
export const CI_LIMIT = 2;
export const FAN_OUT = 4;
export const ciSlot = (body) => T3.within("project-ci", { limit: CI_LIMIT }, body);
export const loopSlot = (body) => T3.within("loop-session", { limit: FAN_OUT }, body);
