// The limits of one local server. devdoc/decisions/server-service.md has the
// reason for each number. A length counts characters, because that costs
// nothing to check, also in the page of the server.

/** For one start, one call, or both when a call starts the server again. */
export const TIME_LIMIT_SECONDS = 10
export const MEMORY_LIMIT_MB = 512

/** Both count as JSON. */
export const MAX_ARGUMENTS_LENGTH = 1_000_000
export const MAX_ANSWER_LENGTH = 5_000_000
/** Calls of one server that did not end yet, the running one included. */
export const MAX_OPEN_CALLS = 100
/** The arguments of these calls together. The main process holds them as text. */
export const MAX_OPEN_ARGUMENTS_LENGTH = 2_000_000

/** The keys and the values of one server together. A value counts as JSON. */
export const STORAGE_CAPACITY = 5_000_000
export const MAX_STORAGE_KEYS = 10_000
export const MAX_KEY_LENGTH = 200
export const MAX_VALUE_LENGTH = 1_000_000

/** Requests of one program that have no answer yet. More than these fail inside the sandbox. One step is a part of them. */
export const MAX_WAITING_REQUESTS = 10_000
export const MAX_WAITING_LENGTH = 5_000_000
/** Changes that the main process takes, writes and answers in one step. */
export const MAX_CHANGES_IN_ONE_STEP = 1_000

export const count = (value: number): string => value.toLocaleString('en-US')
