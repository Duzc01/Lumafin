import { BlurTargetView } from "expo-blur";
import { Stack, Tabs, useSegments } from "expo-router";
import { NativeTabs } from "expo-router/native-tabs";
import type { ComponentRef } from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { SystemBars } from "react-native-edge-to-edge";
import {
  createFloatingTabBarBridge,
  FloatingTabBarBridgeSync,
  FloatingTabBarHost,
  type FloatingTabBarNavProps,
} from "@/components/navigation/FloatingTabBar";
import { RouteErrorBoundary } from "@/components/RouteErrorBoundary";
import { TabsIndexGate } from "@/components/TabsIndexGate";
import type { TVNavBarTab } from "@/components/tv/TVNavBar";
import { TVNavBar } from "@/components/tv/TVNavBar";
import { Colors } from "@/constants/Colors";
import useRouter from "@/hooks/useAppRouter";
import { useHomeExitBackHandler } from "@/hooks/useHomeExitBackHandler";
import { NativeTabContentContext } from "@/hooks/useSafeAreaInsets";
import {
  isAtTabRoot,
  isHomeTabRoot,
  isTabRoute,
  useTVHomeBackHandler,
  useTVTabRootBackHandler,
} from "@/hooks/useTVBackHandler";
import { useSettings } from "@/utils/atoms/settings";
import { eventBus } from "@/utils/eventBus";
import {
  isTVTabGone,
  showsWatchlists,
  type TVTabGroup,
  tvTabGroups,
} from "@/utils/tvTabs";

// Music components are not available on tvOS (TrackPlayer not supported)
const MiniPlayerBar = Platform.isTV
  ? () => null
  : require("@/components/music/MiniPlayerBar").MiniPlayerBar;
const MusicPlaybackEngine = Platform.isTV
  ? () => null
  : require("@/components/music/MusicPlaybackEngine").MusicPlaybackEngine;

// Catches a crash in this layout or a nested one before it reaches the root
// boundary. The fallback replaces the whole navigator, tab bar included, and
// retry remounts it fresh; the session, providers and root layout survive.
export { RouteErrorBoundary as ErrorBoundary };

export const unstable_settings = {
  // Both navigators below open on (home); Expo Router 58 reads the initial
  // route from the layout's anchor rather than an initialRouteName prop.
  anchor: "(home)",
  // A screen that crashes shows the fallback in its own place: the tab bar
  // and the other tabs stay, and retry renders only that screen again.
  // Covered by components/RouteErrorBoundary.test.tsx.
  screenErrorBoundary: RouteErrorBoundary,
};

function TVTabLayout() {
  const { t } = useTranslation();
  const segments = useSegments();
  const router = useRouter();

  const currentTab = segments.find(isTabRoute);
  const atTabRoot = isAtTabRoot(segments);
  const { settings } = useSettings();
  const watchlists = showsWatchlists(settings);

  const tabs: TVNavBarTab[] = useMemo(() => {
    const labels: Record<TVTabGroup, string> = {
      "(home)": t("tabs.home"),
      "(libraries)": t("tabs.library"),
      "(watching)": t("tabs.watching"),
      "(more)": t("tabs.more"),
    };
    return tvTabGroups(watchlists).map((key) => ({ key, label: labels[key] }));
  }, [t, watchlists]);

  const activeTabKey = currentTab ?? "(home)";

  const handleTabChange = useCallback(
    (key: string) => {
      if (key === currentTab) return;

      if (key === "(home)" || key === "(watching)") {
        eventBus.emit("scrollToTop");
      }

      router.replace(`/(auth)/(tabs)/${key}`);
    },
    [currentTab, router],
  );

  const navigateHome = useCallback(() => {
    router.replace("/(auth)/(tabs)/(home)");
  }, [router]);
  useTVTabRootBackHandler(navigateHome, atTabRoot, currentTab);

  // A settings refresh can take Watchlists out of the bar while it is open;
  // tvOS's native tabs handle that themselves, this JS bar does not.
  const tabGone = isTVTabGone(currentTab, watchlists);
  useEffect(() => {
    if (tabGone) navigateHome();
  }, [tabGone, navigateHome]);

  return (
    <View style={{ flex: 1 }}>
      <SystemBars hidden={false} style='light' />
      <Stack screenOptions={{ headerShown: false, animation: "none" }} />
      <TVNavBar
        tabs={tabs}
        activeTabKey={activeTabKey}
        onTabChange={handleTabChange}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 1000,
        }}
      />
    </View>
  );
}

// Keeps tvOS Menu key interception and Android Home double-back exit in step
// with the route. It reads the segments, which change on every navigation, so
// it is a component of its own and the layout above it does not re-render with
// them.
function HomeBackHandler() {
  const segments = useSegments();
  useTVHomeBackHandler();
  useHomeExitBackHandler(isHomeTabRoot(segments));
  return null;
}

function NativeTabsLayout() {
  const { t } = useTranslation();

  return (
    <View style={{ flex: 1 }}>
      <SystemBars hidden={false} style='light' />
      <NativeTabs
        sidebarAdaptable={false}
        backgroundColor='#121212'
        tintColor={Platform.isTV ? undefined : Colors.primary}
        indicatorColor='#392c3b'
      >
        <NativeTabs.Trigger
          name='(home)'
          listeners={{ tabPress: () => eventBus.emit("scrollToTop") }}
        >
          <NativeTabs.Trigger.Label>{t("tabs.home")}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon
            sf='house.fill'
            src={require("@/assets/icons/house.fill.png")}
          />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name='(libraries)' disablePopToTop={Platform.isTV}>
          <NativeTabs.Trigger.Label>
            {t("tabs.library")}
          </NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon
            sf='rectangle.stack.fill'
            src={require("@/assets/icons/rectangle.stack.fill.png")}
          />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger
          name='(watching)'
          disablePopToTop={Platform.isTV}
          listeners={{ tabPress: () => eventBus.emit("scrollToTop") }}
        >
          <NativeTabs.Trigger.Label>
            {t("tabs.watching")}
          </NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf='play.circle.fill' />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger
          name='(more)'
          disablePopToTop={Platform.isTV}
          testID='more-tab'
        >
          <NativeTabs.Trigger.Label>{t("tabs.more")}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon
            sf='ellipsis'
            src={require("@/assets/icons/ellipsis.png")}
          />
        </NativeTabs.Trigger>
      </NativeTabs>
      <MiniPlayerBar />
      <MusicPlaybackEngine />
    </View>
  );
}

function FloatingTabsLayout() {
  const { t } = useTranslation();
  const blurTargetRef = useRef<ComponentRef<typeof View>>(null);
  const tabBarBridge = useMemo(() => createFloatingTabBarBridge(), []);

  const renderTabBar = useCallback(
    (tabBarProps: FloatingTabBarNavProps) => (
      <FloatingTabBarBridgeSync
        bridge={tabBarBridge}
        tabBarProps={tabBarProps}
      />
    ),
    [tabBarBridge],
  );

  return (
    <View style={{ flex: 1 }}>
      <SystemBars hidden={false} style='light' />
      <BlurTargetView ref={blurTargetRef} style={{ flex: 1 }}>
        <Tabs
          tabBar={renderTabBar as React.ComponentProps<typeof Tabs>["tabBar"]}
          screenOptions={{
            headerShown: false,
            sceneStyle: { backgroundColor: "#000000" },
          }}
        >
          <Tabs.Screen
            name='(home)'
            options={{
              title: t("tabs.home"),
            }}
            listeners={{
              tabPress: () => eventBus.emit("scrollToTop"),
            }}
          />
          <Tabs.Screen
            name='(libraries)'
            options={{
              title: t("tabs.library"),
            }}
          />
          <Tabs.Screen
            name='(watching)'
            options={{
              title: t("tabs.watching"),
            }}
            listeners={{
              tabPress: () => eventBus.emit("scrollToTop"),
            }}
          />
          <Tabs.Screen
            name='(more)'
            options={{
              title: t("tabs.more"),
              tabBarButtonTestID: "more-tab",
            }}
          />
          <Tabs.Screen name='(search)' options={{ href: null }} />
          <Tabs.Screen name='index' options={{ href: null }} />
          <Tabs.Screen name='(tv-favorites)' options={{ href: null }} />
          <Tabs.Screen name='(tv-watchlists)' options={{ href: null }} />
          <Tabs.Screen name='(tv-settings)' options={{ href: null }} />
        </Tabs>
      </BlurTargetView>
      <FloatingTabBarHost
        bridge={tabBarBridge}
        blurTarget={Platform.OS === "android" ? blurTargetRef : undefined}
      />
      <MiniPlayerBar
        blurTarget={Platform.OS === "android" ? blurTargetRef : undefined}
      />
      <MusicPlaybackEngine />
    </View>
  );
}

// Covered by components/TabsIndexGate.test.tsx and components/TabsIndexGate.perf-test.tsx.
export default function TabLayout() {
  const isAndroidTV = Platform.isTV && Platform.OS === "android";
  return (
    <TabsIndexGate>
      <HomeBackHandler />
      {isAndroidTV ? (
        <TVTabLayout />
      ) : Platform.isTV ? (
        <NativeTabContentContext.Provider value>
          <NativeTabsLayout />
        </NativeTabContentContext.Provider>
      ) : (
        <FloatingTabsLayout />
      )}
    </TabsIndexGate>
  );
}
