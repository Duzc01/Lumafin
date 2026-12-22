import { type Api, Jellyfin } from "@jellyfin/sdk";
import type { UserDto } from "@jellyfin/sdk/lib/generated-client/models";
import { atom } from "jotai";
import { getDeviceName, getOrSetDeviceId } from "@/utils/device";
import { createApiWithCustomHeaders } from "@/utils/jellyfin/createApi";
import { storage } from "@/utils/mmkv";
import { isSavedSessionPrivate, parseSavedServers } from "@/utils/multiServer";
import { APP_VERSION } from "@/utils/version";

// Kept out of providers/JellyfinProvider so utils/atoms/settings can read the
// api without importing the provider, which imports settings back.
const initialSession = (() => {
  try {
    const token = storage.getString("token");
    const serverUrl = storage.getString("serverUrl");
    if (!serverUrl || !token) return null;
    const userStr = storage.getString("user");
    const user = userStr ? (JSON.parse(userStr) as UserDto) : null;
    const servers = parseSavedServers(storage.getString("previousServers"));
    // A child can start its queries before the provider's launch effect.
    if (isSavedSessionPrivate(servers, serverUrl, user?.Id)) return null;
    const jellyfin = new Jellyfin({
      clientInfo: { name: "Lumafin", version: APP_VERSION },
      deviceInfo: { name: getDeviceName(), id: getOrSetDeviceId() },
    });
    return {
      api: createApiWithCustomHeaders(jellyfin, serverUrl, token),
      user,
    };
  } catch (e) {
    console.error("Failed to initialize API synchronously:", e);
  }
  return null;
})();

export const apiAtom = atom<Api | null>(initialSession?.api ?? null);
export const userAtom = atom<UserDto | null>(initialSession?.user ?? null);
