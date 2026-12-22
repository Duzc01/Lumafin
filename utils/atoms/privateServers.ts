import { atom } from "jotai";

/**
 * In-memory-only set of private server session keys (`normalizedUrl::userId`
 * or `normalizedUrl::`) that have been temporarily revealed as public for the
 * current app run. Never persisted. On TV the auth provider also clears this
 * when the app goes into the background, even if the process stays alive.
 */
export const temporarilyRevealedServerKeysAtom = atom<readonly string[]>([]);
