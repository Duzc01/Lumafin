import { Ionicons } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { useAtom, useAtomValue } from "jotai";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  TVFocusGuideView,
  useWindowDimensions,
  View,
} from "react-native";
import { toast } from "sonner-native";
import { Text } from "@/components/common/Text";
import { TVButton } from "@/components/tv/TVButton";
import { TVSecretTitleTrigger } from "@/components/tv/TVSecretTitleTrigger";
import { HillsTheme } from "@/constants/Colors";
import { getTVDetailContentTop, getTVGridLayout } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useMultiServerSessions } from "@/hooks/useMultiServerSessions";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import { apiAtom, useJellyfin, userAtom } from "@/providers/JellyfinProvider";
import { temporarilyRevealedServerKeysAtom } from "@/utils/atoms/privateServers";
import type { TVOptionItem } from "@/utils/atoms/tvOptionModal";
import {
  buildServerSessionKey,
  extractServerHostLabel,
  filterPublicServerEntries,
  flattenSavedServerEntries,
  isServerEntryHidden,
  normalizeServerUrl,
  type SavedServerEntry,
} from "@/utils/multiServer";
import { scaleSize } from "@/utils/scaleSize";
import {
  deleteAccountCredential,
  removeServerFromList,
  updateAccountPrivacy,
  updateServerPrivacy,
} from "@/utils/secureCredentials";

const HORIZONTAL_PADDING = scaleSize(60);
const GRID_GAP = scaleSize(24);

type EntryAction = "switch" | "toggleTempReveal" | "togglePrivacy" | "remove";

const TVServerEntryCard: React.FC<{
  entry: SavedServerEntry;
  width: number;
  isCurrent: boolean;
  isSwitching: boolean;
  isTempRevealed: boolean;
  isHidden: boolean;
  onPress: () => void;
}> = ({
  entry,
  width,
  isCurrent,
  isSwitching,
  isTempRevealed,
  isHidden,
  onPress,
}) => {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  const [focused, setFocused] = useState(false);

  const badgeText = isCurrent
    ? t("servers.active_badge")
    : isTempRevealed
      ? t("servers.temp_public_badge")
      : isHidden
        ? t("servers.private_badge")
        : null;

  return (
    <Pressable
      testID={`tv-server-card-${entry.key}`}
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      disabled={isSwitching}
      style={{
        width,
        borderRadius: scaleSize(20),
        padding: scaleSize(26),
        backgroundColor: focused ? HillsTheme.accentSolid : HillsTheme.surface,
        borderWidth: focused ? scaleSize(3) : 1,
        borderColor: focused
          ? HillsTheme.accentSolid
          : isCurrent
            ? HillsTheme.accentBorder
            : HillsTheme.border,
        gap: scaleSize(12),
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: scaleSize(16),
        }}
      >
        <View
          style={{
            width: scaleSize(54),
            height: scaleSize(54),
            borderRadius: scaleSize(14),
            backgroundColor: focused
              ? "rgba(0, 0, 0, 0.1)"
              : HillsTheme.surfaceElevated,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Ionicons
            name={entry.isPrivate ? "eye-off-outline" : "server-outline"}
            size={scaleSize(26)}
            color={
              focused ? HillsTheme.accentForeground : HillsTheme.textPrimary
            }
          />
        </View>
        <View style={{ flex: 1, gap: scaleSize(4) }}>
          <Text
            numberOfLines={1}
            style={{
              fontSize: typography.heading,
              fontWeight: "700",
              color: focused
                ? HillsTheme.accentForeground
                : HillsTheme.textPrimary,
            }}
          >
            {entry.displayName}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              fontSize: typography.callout,
              color: focused ? "#4B5563" : HillsTheme.textSecondary,
            }}
          >
            {[entry.account?.username, entry.server.address]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </View>
        {isSwitching ? (
          <ActivityIndicator
            color={
              focused ? HillsTheme.accentForeground : HillsTheme.textPrimary
            }
          />
        ) : badgeText ? (
          <View
            style={{
              paddingHorizontal: scaleSize(14),
              paddingVertical: scaleSize(6),
              borderRadius: scaleSize(999),
              backgroundColor: focused
                ? "rgba(0, 0, 0, 0.12)"
                : HillsTheme.surfaceElevated,
            }}
          >
            <Text
              style={{
                fontSize: typography.callout,
                fontWeight: "600",
                color: focused
                  ? HillsTheme.accentForeground
                  : HillsTheme.textPrimary,
              }}
            >
              {badgeText}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
};

export const TVServersManager: React.FC = () => {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const typography = useScaledTVTypography();
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const queryClient = useQueryClient();
  const { loginWithSavedCredential, logout } = useJellyfin();
  const { savedServers, ensureCurrentAccountSaved } = useMultiServerSessions();
  const { showOptions } = useTVOptionModal();
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [showPrivateMode, setShowPrivateMode] = useState(false);
  const [temporarilyRevealedKeys, setTemporarilyRevealedKeys] = useAtom(
    temporarilyRevealedServerKeysAtom,
  );

  const currentUrl = normalizeServerUrl(api?.basePath);
  const currentSessionKey =
    api?.basePath && user?.Id
      ? buildServerSessionKey(api.basePath, user.Id)
      : null;

  const handleTogglePrivateMode = useCallback(() => {
    setShowPrivateMode((previous) => {
      const next = !previous;
      toast.success(
        next
          ? t("servers.private_mode_unlocked")
          : t("servers.private_mode_hidden"),
      );
      return next;
    });
  }, [t]);

  const hasCurrentInSaved = useMemo(
    () =>
      savedServers.some(
        (server) =>
          normalizeServerUrl(server.address) === currentUrl &&
          server.accounts?.some((account) => account.userId === user?.Id),
      ),
    [currentUrl, savedServers, user?.Id],
  );

  const allEntries = useMemo(
    () => flattenSavedServerEntries(savedServers),
    [savedServers],
  );

  const visibleEntries = useMemo(
    () =>
      showPrivateMode
        ? allEntries
        : filterPublicServerEntries(allEntries, temporarilyRevealedKeys),
    [allEntries, showPrivateMode, temporarilyRevealedKeys],
  );

  const invalidateMultiServerQueries = useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: ["multi-server-sessions"],
    });
    await queryClient.invalidateQueries({ queryKey: ["watching"] });
    await queryClient.invalidateQueries({ queryKey: ["user-views"] });
    await queryClient.invalidateQueries({ queryKey: ["search"] });
  }, [queryClient]);

  const fallbackAwayFromHiddenEntry = useCallback(
    async (hiddenKey: string, nextRevealedKeys: readonly string[]) => {
      if (currentSessionKey === null || hiddenKey !== currentSessionKey) return;
      const fallback = allEntries.find(
        (candidate) =>
          candidate.key !== hiddenKey &&
          !isServerEntryHidden(
            candidate.key,
            candidate.isPrivate,
            nextRevealedKeys,
          ) &&
          candidate.account?.securityType === "none",
      );
      if (fallback?.account) {
        try {
          await loginWithSavedCredential(
            fallback.server.address,
            fallback.account.userId,
          );
        } catch {}
      }
    },
    [allEntries, currentSessionKey, loginWithSavedCredential],
  );

  const handleTogglePrivacy = useCallback(
    async (entry: SavedServerEntry) => {
      const nextPrivate = !entry.isPrivate;
      if (entry.account) {
        updateAccountPrivacy(
          entry.server.address,
          entry.account.userId,
          nextPrivate,
        );
      } else {
        updateServerPrivacy(entry.server.address, nextPrivate);
      }
      const nextRevealedKeys = temporarilyRevealedKeys.filter(
        (key) => key !== entry.key,
      );
      if (nextRevealedKeys.length !== temporarilyRevealedKeys.length) {
        setTemporarilyRevealedKeys(nextRevealedKeys);
      }
      await invalidateMultiServerQueries();
      if (nextPrivate) {
        toast.success(
          t("servers.marked_private_toast", { name: entry.displayName }),
        );
        await fallbackAwayFromHiddenEntry(entry.key, nextRevealedKeys);
      } else {
        toast.success(
          t("servers.marked_public_toast", { name: entry.displayName }),
        );
      }
    },
    [
      fallbackAwayFromHiddenEntry,
      invalidateMultiServerQueries,
      setTemporarilyRevealedKeys,
      t,
      temporarilyRevealedKeys,
    ],
  );

  const handleToggleTempReveal = useCallback(
    async (entry: SavedServerEntry) => {
      const isCurrentlyRevealed = temporarilyRevealedKeys.includes(entry.key);
      const nextRevealedKeys = isCurrentlyRevealed
        ? temporarilyRevealedKeys.filter((key) => key !== entry.key)
        : [...temporarilyRevealedKeys, entry.key];
      setTemporarilyRevealedKeys(nextRevealedKeys);
      await invalidateMultiServerQueries();
      if (isCurrentlyRevealed) {
        toast.success(
          t("servers.temp_hidden_toast", { name: entry.serverName }),
        );
        await fallbackAwayFromHiddenEntry(entry.key, nextRevealedKeys);
      } else {
        toast.success(
          t("servers.tv_temp_public_toast", { name: entry.displayName }),
        );
      }
    },
    [
      fallbackAwayFromHiddenEntry,
      invalidateMultiServerQueries,
      setTemporarilyRevealedKeys,
      t,
      temporarilyRevealedKeys,
    ],
  );

  const handleSwitchAccount = useCallback(
    async (entry: SavedServerEntry) => {
      if (!entry.account) return;
      if (currentSessionKey !== null && entry.key === currentSessionKey) return;
      if (entry.account.securityType !== "none") {
        await logout();
        return;
      }
      setSwitchingKey(entry.key);
      try {
        await ensureCurrentAccountSaved();
        await loginWithSavedCredential(
          entry.server.address,
          entry.account.userId,
        );
        await queryClient.invalidateQueries({
          queryKey: ["multi-server-sessions"],
        });
        toast.success(t("servers.switched_toast", { name: entry.displayName }));
      } catch (error) {
        const message =
          error instanceof Error ? error.message : t("server.session_expired");
        Alert.alert(t("login.connection_failed"), message);
      } finally {
        setSwitchingKey(null);
      }
    },
    [
      currentSessionKey,
      ensureCurrentAccountSaved,
      loginWithSavedCredential,
      logout,
      queryClient,
      t,
    ],
  );

  const handleRemoveEntry = useCallback(
    (entry: SavedServerEntry) => {
      const isCurrentEntry =
        currentSessionKey !== null && entry.key === currentSessionKey;
      Alert.alert(
        t("servers.remove_server_title"),
        isCurrentEntry
          ? t("servers.remove_current_server_confirm", {
              name: entry.displayName,
            })
          : t("servers.remove_server_confirm", { name: entry.displayName }),
        [
          { text: t("common.cancel"), style: "cancel" },
          {
            text: t("common.delete"),
            style: "destructive",
            onPress: async () => {
              const remainingAccounts = (entry.server.accounts ?? []).filter(
                (candidate) =>
                  !entry.account || candidate.userId !== entry.account.userId,
              );
              if (!entry.account || remainingAccounts.length === 0) {
                await removeServerFromList(entry.server.address);
              } else {
                await deleteAccountCredential(
                  entry.server.address,
                  entry.account.userId,
                );
              }
              setTemporarilyRevealedKeys((prev) =>
                prev.filter((key) => key !== entry.key),
              );
              await queryClient.invalidateQueries({
                queryKey: ["multi-server-sessions"],
              });
              if (isCurrentEntry) {
                const fallback = allEntries.find(
                  (candidate) =>
                    candidate.key !== entry.key &&
                    !candidate.isPrivate &&
                    candidate.account?.securityType === "none",
                );
                if (fallback?.account) {
                  try {
                    await loginWithSavedCredential(
                      fallback.server.address,
                      fallback.account.userId,
                    );
                    return;
                  } catch {}
                }
                await logout();
              }
            },
          },
        ],
      );
    },
    [
      allEntries,
      currentSessionKey,
      loginWithSavedCredential,
      logout,
      queryClient,
      setTemporarilyRevealedKeys,
      t,
    ],
  );

  const openEntryActions = useCallback(
    (entry: SavedServerEntry) => {
      const isCurrentEntry =
        currentSessionKey !== null && entry.key === currentSessionKey;
      const isTempRevealed =
        entry.isPrivate && temporarilyRevealedKeys.includes(entry.key);
      const options: TVOptionItem<EntryAction>[] = [];
      if (entry.account && !isCurrentEntry) {
        options.push({
          label: t("servers.tap_to_switch"),
          value: "switch",
          selected: false,
        });
      }
      if (showPrivateMode && entry.isPrivate) {
        options.push({
          label: isTempRevealed
            ? t("servers.tv_action_hide_temp_public")
            : t("servers.tv_action_show_temp_public"),
          value: "toggleTempReveal",
          selected: isTempRevealed,
        });
      }
      if (showPrivateMode) {
        options.push({
          label: entry.isPrivate
            ? t("servers.tv_action_make_public")
            : t("servers.tv_action_make_private"),
          value: "togglePrivacy",
          selected: entry.isPrivate,
        });
      }
      options.push({
        label: t("common.delete"),
        value: "remove",
        selected: false,
      });

      showOptions({
        title: entry.displayName,
        options,
        onSelect: (action) => {
          if (action === "switch") void handleSwitchAccount(entry);
          else if (action === "toggleTempReveal")
            void handleToggleTempReveal(entry);
          else if (action === "togglePrivacy") void handleTogglePrivacy(entry);
          else if (action === "remove") handleRemoveEntry(entry);
        },
      });
    },
    [
      currentSessionKey,
      handleRemoveEntry,
      handleSwitchAccount,
      handleTogglePrivacy,
      handleToggleTempReveal,
      showOptions,
      showPrivateMode,
      t,
      temporarilyRevealedKeys,
    ],
  );

  const horizontalPadding = insets.left + HORIZONTAL_PADDING;
  const { cardWidth } = getTVGridLayout(
    windowWidth - 2 * horizontalPadding,
    scaleSize(620),
    GRID_GAP,
    1,
    2,
  );

  return (
    <View style={{ flex: 1, backgroundColor: HillsTheme.background }}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingTop: getTVDetailContentTop(insets.top),
          paddingHorizontal: horizontalPadding,
          paddingBottom: insets.bottom + scaleSize(80),
          gap: scaleSize(28),
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: scaleSize(24),
          }}
        >
          <View style={{ flex: 1, gap: scaleSize(8) }}>
            <TVSecretTitleTrigger
              testID='tv-servers-title'
              title={t("servers.title")}
              onTogglePrivateMode={handleTogglePrivateMode}
              textStyle={{
                fontSize: typography.title,
                fontWeight: "700",
                color: HillsTheme.textPrimary,
              }}
            />
            <Text
              style={{
                fontSize: typography.callout,
                color: HillsTheme.textSecondary,
              }}
            >
              {t("servers.manager_subtitle")}
            </Text>
          </View>
          <TVButton
            variant='primary'
            hasTVPreferredFocus
            onPress={() => router.push("/(auth)/add-server")}
          >
            <Ionicons
              name='add'
              size={scaleSize(26)}
              color='#000000'
              style={{ marginRight: scaleSize(8) }}
            />
            <Text
              style={{
                fontSize: typography.callout,
                fontWeight: "700",
                color: "#000000",
              }}
            >
              {t("servers.add_server")}
            </Text>
          </TVButton>
        </View>

        {showPrivateMode && (
          <View
            testID='tv-servers-private-mode-banner'
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: scaleSize(16),
              paddingHorizontal: scaleSize(24),
              paddingVertical: scaleSize(16),
              borderRadius: scaleSize(16),
              backgroundColor: HillsTheme.surface,
              borderWidth: 1,
              borderColor: HillsTheme.accentBorder,
            }}
          >
            <Text
              style={{
                flex: 1,
                fontSize: typography.callout,
                color: HillsTheme.textPrimary,
              }}
            >
              {t("servers.private_mode_banner")}
            </Text>
            <TVButton variant='glass' onPress={() => setShowPrivateMode(false)}>
              <Text
                style={{
                  fontSize: typography.callout,
                  fontWeight: "600",
                  color: HillsTheme.textPrimary,
                }}
              >
                {t("servers.private_mode_done")}
              </Text>
            </TVButton>
          </View>
        )}

        {!hasCurrentInSaved && api?.basePath && user?.Id && (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: scaleSize(20),
              padding: scaleSize(24),
              borderRadius: scaleSize(20),
              backgroundColor: HillsTheme.surface,
              borderWidth: 1,
              borderColor: HillsTheme.border,
            }}
          >
            <View style={{ flex: 1, gap: scaleSize(4) }}>
              <Text
                style={{
                  fontSize: typography.heading,
                  fontWeight: "700",
                  color: HillsTheme.textPrimary,
                }}
              >
                {extractServerHostLabel(api.basePath) || api.basePath}
              </Text>
              <Text
                style={{
                  fontSize: typography.callout,
                  color: HillsTheme.textSecondary,
                }}
              >
                {user.Name} · {api.basePath}
              </Text>
            </View>
            <TVButton
              variant='glass'
              onPress={async () => {
                await ensureCurrentAccountSaved();
                await queryClient.invalidateQueries({
                  queryKey: ["multi-server-sessions"],
                });
                toast.success(t("servers.saved_current_toast"));
              }}
            >
              <Text
                style={{
                  fontSize: typography.callout,
                  fontWeight: "600",
                  color: HillsTheme.textPrimary,
                }}
              >
                {t("servers.save_current_session")}
              </Text>
            </TVButton>
          </View>
        )}

        <TVFocusGuideView
          autoFocus
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: GRID_GAP,
          }}
        >
          {visibleEntries.map((entry) => {
            const isTempRevealed =
              entry.isPrivate && temporarilyRevealedKeys.includes(entry.key);
            const isHidden = entry.isPrivate && !isTempRevealed;
            const isCurrent =
              currentSessionKey !== null && entry.key === currentSessionKey;
            return (
              <TVServerEntryCard
                key={entry.key}
                entry={entry}
                width={cardWidth}
                isCurrent={isCurrent}
                isSwitching={switchingKey === entry.key}
                isTempRevealed={isTempRevealed}
                isHidden={isHidden}
                onPress={() => openEntryActions(entry)}
              />
            );
          })}
        </TVFocusGuideView>
      </ScrollView>
    </View>
  );
};
