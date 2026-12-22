import { type Api, Jellyfin } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  UserDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getAuthenticationApi } from "@jellyfin/sdk/lib/utils/api";
import { getDeviceName, getOrSetDeviceId } from "@/utils/device";
import { createApiWithCustomHeaders } from "@/utils/jellyfin/createApi";
import {
  getAccountCredential,
  type SavedServer,
  type SavedServerAccount,
  saveAccountCredential,
} from "@/utils/secureCredentials";
import { APP_VERSION } from "@/utils/version";

export const ALL_SERVERS_FILTER = "all" as const;

export interface ServerSession {
  /** Stable identifier for this server+account pair (`normalizedUrl::userId`). */
  key: string;
  serverUrl: string;
  serverName: string;
  userId: string;
  username: string;
  api: Api;
  isCurrent: boolean;
}

/**
 * Flattened saved server entry keyed by `(serverUrl, userId)` so each user on
 * the same Jellyfin server behaves as an independent server entry.
 */
export interface SavedServerEntry {
  /** `normalizedUrl::userId`, or `normalizedUrl::` when the server has no saved accounts yet. */
  key: string;
  server: SavedServer;
  account: SavedServerAccount | null;
  /** Base server label without username suffix. */
  serverName: string;
  /** Disambiguated label for chips/headers when multiple users share the same server URL. */
  displayName: string;
  isPrivate: boolean;
}

export interface FederatedItem<T extends BaseItemDto = BaseItemDto> {
  item: T;
  server: ServerSession;
  /** Unique across servers even when two servers share an item id. */
  compositeId: string;
}

export const normalizeServerUrl = (url: string | undefined | null): string =>
  (url ?? "").trim().replace(/\/+$/, "").toLowerCase();

export const extractServerHostLabel = (
  url: string | undefined | null,
): string | null => {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.hostname || null;
  } catch {
    return url.replace(/^https?:\/\//i, "").split("/")[0] || null;
  }
};

export const buildServerSessionKey = (
  serverUrl: string,
  userId: string,
): string => `${normalizeServerUrl(serverUrl)}::${userId}`;

export const buildCompositeItemId = (
  serverKey: string,
  itemId: string,
): string => `${serverKey}::${itemId}`;

export const parseSavedServers = (
  previousServersJson: string | undefined,
): SavedServer[] => {
  if (!previousServersJson) return [];
  try {
    const parsed = JSON.parse(previousServersJson);
    return Array.isArray(parsed) ? (parsed as SavedServer[]) : [];
  } catch {
    return [];
  }
};

export const isServerPrivate = (
  server: Pick<SavedServer, "isPrivate"> | undefined | null,
): boolean => Boolean(server?.isPrivate);

export const isAccountPrivate = (
  server: Pick<SavedServer, "isPrivate"> | undefined | null,
  account: Pick<SavedServerAccount, "isPrivate"> | undefined | null,
): boolean => {
  if (account?.isPrivate !== undefined) return Boolean(account.isPrivate);
  return Boolean(server?.isPrivate);
};

export const isSavedSessionPrivate = (
  servers: readonly SavedServer[],
  serverUrl: string,
  userId: string | null | undefined,
): boolean => {
  const normalizedUrl = normalizeServerUrl(serverUrl);
  const server = servers.find(
    (entry) => normalizeServerUrl(entry.address) === normalizedUrl,
  );
  const account = userId
    ? server?.accounts?.find((entry) => entry.userId === userId)
    : undefined;
  return isAccountPrivate(server, account);
};

/**
 * Returns whether a saved `(server, account)` entry is currently hidden from
 * normal UI: it must be marked private AND not temporarily revealed in memory.
 */
export const isServerEntryHidden = (
  entryKey: string,
  isPrivate: boolean,
  temporarilyRevealedKeys?: ReadonlySet<string> | readonly string[],
): boolean => {
  if (!isPrivate) return false;
  if (!temporarilyRevealedKeys) return true;
  if (Array.isArray(temporarilyRevealedKeys)) {
    return !temporarilyRevealedKeys.includes(entryKey);
  }
  return !(temporarilyRevealedKeys as ReadonlySet<string>).has(entryKey);
};

const toRevealedKeySet = (
  keys?: ReadonlySet<string> | readonly string[],
): ReadonlySet<string> => {
  if (!keys) return new Set();
  return Array.isArray(keys) ? new Set(keys) : (keys as ReadonlySet<string>);
};
export const resolveAccountBaseServerName = (
  server: Pick<SavedServer, "address" | "name"> | undefined | null,
  account?: Pick<SavedServerAccount, "serverName"> | null,
  fallbackUrl?: string | null,
): string => {
  const address = server?.address || fallbackUrl || "";
  return (
    account?.serverName?.trim() ||
    server?.name?.trim() ||
    extractServerHostLabel(address) ||
    address
  );
};

export const formatServerAccountDisplayName = ({
  baseName,
  username,
  disambiguateWithUsername,
}: {
  baseName: string;
  username?: string | null;
  disambiguateWithUsername: boolean;
}): string => {
  const cleanBase = baseName.trim();
  const cleanUser = username?.trim();
  if (!disambiguateWithUsername || !cleanUser) return cleanBase;
  if (cleanBase.toLowerCase().includes(cleanUser.toLowerCase())) {
    return cleanBase;
  }
  return `${cleanBase} (${cleanUser})`;
};

/**
 * Flattens saved servers into per-`(serverUrl, userId)` entries.
 * Servers with zero saved accounts still produce one entry (`account: null`).
 */
export const flattenSavedServerEntries = (
  servers: SavedServer[],
): SavedServerEntry[] => {
  const rawEntries: Array<{
    key: string;
    normalizedUrl: string;
    server: SavedServer;
    account: SavedServerAccount | null;
    baseName: string;
    isPrivate: boolean;
  }> = [];

  const countByUrl = new Map<string, number>();

  for (const server of servers) {
    const normalizedUrl = normalizeServerUrl(server.address);
    const accounts = server.accounts ?? [];
    if (accounts.length === 0) {
      rawEntries.push({
        key: buildServerSessionKey(server.address, ""),
        normalizedUrl,
        server,
        account: null,
        baseName: resolveAccountBaseServerName(server),
        isPrivate: Boolean(server.isPrivate),
      });
      countByUrl.set(normalizedUrl, (countByUrl.get(normalizedUrl) ?? 0) + 1);
      continue;
    }

    for (const account of accounts) {
      rawEntries.push({
        key: buildServerSessionKey(server.address, account.userId),
        normalizedUrl,
        server,
        account,
        baseName: resolveAccountBaseServerName(server, account),
        isPrivate: isAccountPrivate(server, account),
      });
      countByUrl.set(normalizedUrl, (countByUrl.get(normalizedUrl) ?? 0) + 1);
    }
  }

  return rawEntries.map((entry) => {
    const hasMultipleOnUrl = (countByUrl.get(entry.normalizedUrl) ?? 0) > 1;
    return {
      key: entry.key,
      server: entry.server,
      account: entry.account,
      serverName: entry.baseName,
      displayName: formatServerAccountDisplayName({
        baseName: entry.baseName,
        username: entry.account?.username,
        disambiguateWithUsername: hasMultipleOnUrl,
      }),
      isPrivate: entry.isPrivate,
    };
  });
};

export const filterPublicServerEntries = (
  entries: SavedServerEntry[],
  temporarilyRevealedKeys?: ReadonlySet<string> | readonly string[],
): SavedServerEntry[] => {
  const revealedSet = toRevealedKeySet(temporarilyRevealedKeys);
  const publicEntries = entries.filter(
    (entry) => !isServerEntryHidden(entry.key, entry.isPrivate, revealedSet),
  );
  const countByUrl = new Map<string, number>();
  for (const entry of publicEntries) {
    const normalizedUrl = normalizeServerUrl(entry.server.address);
    countByUrl.set(normalizedUrl, (countByUrl.get(normalizedUrl) ?? 0) + 1);
  }
  return publicEntries.map((entry) => {
    const normalizedUrl = normalizeServerUrl(entry.server.address);
    return {
      ...entry,
      displayName: formatServerAccountDisplayName({
        baseName: entry.serverName,
        username: entry.account?.username,
        disambiguateWithUsername: (countByUrl.get(normalizedUrl) ?? 0) > 1,
      }),
    };
  });
};

/**
 * Filters saved servers down to public entries only (preserving `SavedServer[]`
 * shape for legacy callers while stripping individual hidden private accounts).
 */
export const filterPublicServers = (
  servers: SavedServer[],
  temporarilyRevealedKeys?: ReadonlySet<string> | readonly string[],
): SavedServer[] => {
  const revealedSet = toRevealedKeySet(temporarilyRevealedKeys);
  const result: SavedServer[] = [];
  for (const server of servers) {
    const accounts = server.accounts ?? [];
    if (accounts.length === 0) {
      const key = buildServerSessionKey(server.address, "");
      if (!isServerEntryHidden(key, Boolean(server.isPrivate), revealedSet)) {
        result.push(server);
      }
      continue;
    }
    const publicAccounts = accounts.filter(
      (account) =>
        !isServerEntryHidden(
          buildServerSessionKey(server.address, account.userId),
          isAccountPrivate(server, account),
          revealedSet,
        ),
    );
    if (publicAccounts.length === 0) continue;
    result.push({
      ...server,
      accounts: publicAccounts,
    });
  }
  return result;
};

let sharedJellyfin: Jellyfin | null = null;

export const getSharedJellyfinClient = (): Jellyfin => {
  if (!sharedJellyfin) {
    sharedJellyfin = new Jellyfin({
      clientInfo: { name: "Lumafin", version: APP_VERSION },
      deviceInfo: {
        name: getDeviceName(),
        id: getOrSetDeviceId(),
      },
    });
  }
  return sharedJellyfin;
};

/**
 * Resolves all `(serverUrl, userId)` sessions that can be queried concurrently:
 * the currently active session plus every other saved non-private account whose
 * stored token requires no extra unlock (`securityType === "none"`).
 *
 * Different users on the same server URL are treated as independent servers,
 * keyed by `buildServerSessionKey(serverUrl, userId)`.
 */
export async function resolveConnectedServers({
  currentApi,
  currentUser,
  savedServers,
  temporarilyRevealedKeys,
  jellyfinClient,
}: {
  currentApi: Api | null;
  currentUser: UserDto | null;
  savedServers: SavedServer[];
  temporarilyRevealedKeys?: ReadonlySet<string> | readonly string[];
  jellyfinClient?: Jellyfin;
}): Promise<ServerSession[]> {
  const revealedSet = toRevealedKeySet(temporarilyRevealedKeys);
  const rawSessions: Array<
    ServerSession & { normalizedUrl: string; baseName: string }
  > = [];
  const seenSessionKeys = new Set<string>();

  const currentUrl = currentApi?.basePath
    ? normalizeServerUrl(currentApi.basePath)
    : "";
  const currentMatched = currentUrl
    ? savedServers.find(
        (server) => normalizeServerUrl(server.address) === currentUrl,
      )
    : undefined;
  const currentMatchedAccount =
    currentMatched && currentUser?.Id
      ? currentMatched.accounts?.find(
          (account) => account.userId === currentUser.Id,
        )
      : undefined;
  const isCurrentPrivate = isAccountPrivate(
    currentMatched,
    currentMatchedAccount,
  );

  if (currentApi?.basePath && currentUser?.Id) {
    const currentKey = buildServerSessionKey(
      currentApi.basePath,
      currentUser.Id,
    );
    seenSessionKeys.add(currentKey);
    if (!isServerEntryHidden(currentKey, isCurrentPrivate, revealedSet)) {
      const baseName = resolveAccountBaseServerName(
        currentMatched,
        currentMatchedAccount,
        currentApi.basePath,
      );
      rawSessions.push({
        key: currentKey,
        normalizedUrl: currentUrl,
        baseName,
        serverUrl: currentApi.basePath,
        serverName: baseName,
        userId: currentUser.Id,
        username: currentUser.Name || currentMatchedAccount?.username || "",
        api: currentApi,
        isCurrent: true,
      });
    }
  }

  const client = jellyfinClient ?? getSharedJellyfinClient();

  for (const server of savedServers) {
    const normalized = normalizeServerUrl(server.address);
    if (!normalized) continue;

    const unlockedAccounts = (server.accounts ?? [])
      .filter(
        (account) =>
          account.securityType === "none" &&
          !isServerEntryHidden(
            buildServerSessionKey(server.address, account.userId),
            isAccountPrivate(server, account),
            revealedSet,
          ),
      )
      .sort((left, right) => (right.savedAt ?? 0) - (left.savedAt ?? 0));

    for (const account of unlockedAccounts) {
      const sessionKey = buildServerSessionKey(server.address, account.userId);
      if (seenSessionKeys.has(sessionKey)) continue;

      const credential = await getAccountCredential(
        server.address,
        account.userId,
      ).catch(() => null);
      if (!credential?.token) continue;

      const resolvedKey = buildServerSessionKey(
        server.address,
        credential.userId,
      );
      if (seenSessionKeys.has(resolvedKey)) continue;

      const baseName =
        account.serverName?.trim() ||
        credential.serverName?.trim() ||
        server.name?.trim() ||
        extractServerHostLabel(server.address) ||
        server.address;

      rawSessions.push({
        key: resolvedKey,
        normalizedUrl: normalized,
        baseName,
        serverUrl: server.address,
        serverName: baseName,
        userId: credential.userId,
        username: credential.username || account.username,
        api: createApiWithCustomHeaders(
          client,
          server.address,
          credential.token,
        ),
        isCurrent: false,
      });
      seenSessionKeys.add(sessionKey);
      seenSessionKeys.add(resolvedKey);
    }
  }

  const countByUrl = new Map<string, number>();
  for (const session of rawSessions) {
    countByUrl.set(
      session.normalizedUrl,
      (countByUrl.get(session.normalizedUrl) ?? 0) + 1,
    );
  }

  return rawSessions.map(({ normalizedUrl, baseName, ...session }) => ({
    ...session,
    serverName: formatServerAccountDisplayName({
      baseName,
      username: session.username,
      disambiguateWithUsername: (countByUrl.get(normalizedUrl) ?? 0) > 1,
    }),
  }));
}

/**
 * Queries every connected server concurrently and collects results while
 * isolating individual server failures (offline / expired token / timeout).
 */
export async function fetchAcrossServers<T extends BaseItemDto = BaseItemDto>(
  servers: ServerSession[],
  fetcher: (server: ServerSession) => Promise<T[]>,
): Promise<FederatedItem<T>[]> {
  if (servers.length === 0) return [];

  const settled = await Promise.allSettled(
    servers.map(async (server) => {
      const items = await fetcher(server);
      return { server, items };
    }),
  );

  const results: FederatedItem<T>[] = [];
  const seenCompositeIds = new Set<string>();

  for (const outcome of settled) {
    if (outcome.status !== "fulfilled") continue;
    const { server, items } = outcome.value;
    for (const item of items) {
      if (!item?.Id) continue;
      const compositeId = buildCompositeItemId(server.key, item.Id);
      if (seenCompositeIds.has(compositeId)) continue;
      seenCompositeIds.add(compositeId);
      results.push({ item, server, compositeId });
    }
  }

  return results;
}

export function filterFederatedItemsByServer<T extends BaseItemDto>(
  entries: FederatedItem<T>[],
  serverFilter: string,
): FederatedItem<T>[] {
  if (serverFilter === ALL_SERVERS_FILTER) return entries;
  return entries.filter((entry) => entry.server.key === serverFilter);
}

/**
 * Authenticates against an additional Jellyfin server while signed in, without
 * mutating the active session (`apiAtom`). Persists the saved credential so the
 * server immediately participates in switching and federated views.
 */
export async function authenticateAndSaveServer({
  serverUrl,
  serverName,
  username,
  password,
  jellyfinClient,
}: {
  serverUrl: string;
  serverName: string;
  username: string;
  password: string;
  jellyfinClient?: Jellyfin;
}): Promise<{
  serverUrl: string;
  serverName: string;
  userId: string;
  username: string;
}> {
  const client = jellyfinClient ?? getSharedJellyfinClient();
  const tempApi = createApiWithCustomHeaders(client, serverUrl);
  const authResponse = await getAuthenticationApi(
    tempApi,
  ).authenticateUserByName({
    authenticateUserByName: {
      Username: username.trim(),
      Pw: password,
    },
  });

  const accessToken = authResponse.data.AccessToken;
  const authUser = authResponse.data.User;
  if (!accessToken || !authUser?.Id) {
    throw new Error("Incomplete authentication response from server");
  }

  const resolvedServerName =
    serverName.trim() || extractServerHostLabel(serverUrl) || serverUrl;
  const resolvedUsername = authUser.Name || username.trim();

  await saveAccountCredential({
    serverUrl,
    serverName: resolvedServerName,
    token: accessToken,
    userId: authUser.Id,
    username: resolvedUsername,
    savedAt: Date.now(),
    securityType: "none",
    primaryImageTag: authUser.PrimaryImageTag ?? undefined,
  });

  return {
    serverUrl,
    serverName: resolvedServerName,
    userId: authUser.Id,
    username: resolvedUsername,
  };
}
