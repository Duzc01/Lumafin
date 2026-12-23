import { act, render, screen } from "@testing-library/react-native";
import { createContext, type ReactNode, useState } from "react";
import { BackHandler, Text } from "react-native";
import { toast } from "sonner-native";
import TabLayout from "@/app/(auth)/(tabs)/_layout";
import { HOME_EXIT_TOAST_ID } from "@/hooks/useHomeExitBackHandler";
import {
  disableTVMenuKeyInterception,
  enableTVMenuKeyInterception,
} from "@/hooks/useTVBackPress";
import { stubReactNative } from "@/test-utils/reactNative";
import { TabsIndexGate } from "./TabsIndexGate";

// A context stands in for the router's segment store so a test can navigate by
// updating the value, the way Expo Router notifies `useSegments` at runtime:
// consumers re-render, the elements above them do not.
const mockSegmentsContext = createContext<string[]>([
  "(auth)",
  "(tabs)",
  "(home)",
]);
jest.mock("expo-router", () => {
  const { createElement, useContext: readContext } = require("react");
  const { Text: Label } = require("react-native");
  const TabsScreen = ({ name }: { name: string }) => {
    mockMobileScreenRenders[name] = (mockMobileScreenRenders[name] ?? 0) + 1;
    return null;
  };
  const Tabs = ({ children }: { children?: ReactNode }) => children;
  Tabs.Screen = TabsScreen;
  return {
    ...jest.requireActual("@/test-utils/expoRouterModule"),
    useSegments: () => readContext(mockSegmentsContext),
    Redirect: ({ href }: { href: string }) =>
      createElement(Label, null, `redirect:${href}`),
    Stack: () => null,
    Tabs,
  };
});

let mockSetSegments: (segments: string[]) => void = () => {};
const SegmentsProvider = ({
  initial,
  children,
}: {
  initial: string[];
  children: ReactNode;
}) => {
  const [segments, setSegments] = useState(initial);
  mockSetSegments = setSegments;
  return (
    <mockSegmentsContext.Provider value={segments}>
      {children}
    </mockSegmentsContext.Provider>
  );
};
const navigate = async (segments: string[]) => {
  await act(async () => {
    mockSetSegments(segments);
  });
};

jest.mock("@/components/tv/TVNavBar", () => {
  const { createElement } = require("react");
  const { Text: Label } = require("react-native");
  return { TVNavBar: () => createElement(Label, null, "tv-nav-bar") };
});
jest.mock("@/components/music/MiniPlayerBar", () => ({
  MiniPlayerBar: () => null,
}));
jest.mock("@/components/music/MusicPlaybackEngine", () => ({
  MusicPlaybackEngine: () => null,
}));
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);

// The native tab bar is not in Jest: a stand-in that counts how often each
// trigger rendered, since recreating the triggers on every navigation is the
// regression this guards.
const mockTriggerRenders: Record<string, number> = {};
const mockMobileScreenRenders: Record<string, number> = {};
jest.mock("expo-router/native-tabs", () => {
  const { createElement } = require("react");
  const { Text: Label } = require("react-native");
  const Trigger = ({
    children,
    name,
  }: {
    name: string;
    children?: ReactNode;
  }) => {
    mockTriggerRenders[name] = (mockTriggerRenders[name] ?? 0) + 1;
    return children;
  };
  Trigger.Label = ({ children }: { children?: ReactNode }) =>
    createElement(Label, null, children);
  Trigger.Icon = () => null;
  const NativeTabs = ({ children }: { children?: ReactNode }) => children;
  NativeTabs.Trigger = Trigger;
  return { NativeTabs };
});

const renderLayout = async (
  segments: string[] = ["(auth)", "(tabs)", "(home)"],
) => {
  mockSetSegments = () => {};
  await render(
    <SegmentsProvider initial={segments}>
      <TabLayout />
    </SegmentsProvider>,
  );
};

let childRenders = 0;
const Child = () => {
  childRenders++;
  return <Text>tabs</Text>;
};

beforeEach(() => {
  childRenders = 0;
  for (const name of Object.keys(mockTriggerRenders)) {
    delete mockTriggerRenders[name];
  }
  for (const name of Object.keys(mockMobileScreenRenders)) {
    delete mockMobileScreenRenders[name];
  }
  stubReactNative();
});

afterEach(() => {
  stubReactNative();
});

describe("TabsIndexGate", () => {
  test("renders its children on a tab", async () => {
    await render(
      <SegmentsProvider initial={["(auth)", "(tabs)", "(home)"]}>
        <TabsIndexGate>
          <Child />
        </TabsIndexGate>
      </SegmentsProvider>,
    );

    expect(screen.getByText("tabs")).toBeTruthy();
  });

  test("redirects Home from the tabs group's index route", async () => {
    await render(
      <SegmentsProvider initial={["(auth)", "(tabs)"]}>
        <TabsIndexGate>
          <Child />
        </TabsIndexGate>
      </SegmentsProvider>,
    );

    expect(screen.getByText("redirect:/(auth)/(tabs)/(home)")).toBeTruthy();
    expect(screen.queryByText("tabs")).toBeNull();
  });

  // The layout used to subscribe to the segments, so every tab switch rebuilt
  // the tab triggers. The gate re-renders on a navigation; its children do not.
  test("does not re-render its children when the segments change", async () => {
    const children = <Child />;
    await render(
      <SegmentsProvider initial={["(auth)", "(tabs)", "(home)"]}>
        <TabsIndexGate>{children}</TabsIndexGate>
      </SegmentsProvider>,
    );

    await navigate(["(auth)", "(tabs)", "(search)"]);

    expect(screen.getByText("tabs")).toBeTruthy();
    expect(childRenders).toBe(1);
  });
});

describe("TabLayout", () => {
  // Every navigation used to re-render this layout and recreate each tab screen.
  test("a tab switch does not re-render the mobile tab screens", async () => {
    await renderLayout();
    const rendered = { ...mockMobileScreenRenders };
    expect(Object.keys(rendered).length).toBeGreaterThan(0);
    expect(Object.keys(mockTriggerRenders)).toHaveLength(0);

    await navigate(["(auth)", "(tabs)", "(search)"]);
    await navigate(["(auth)", "(tabs)", "(libraries)"]);

    expect(mockMobileScreenRenders).toEqual(rendered);
  });

  test("on tvOS a tab switch does not re-render the native tab triggers", async () => {
    stubReactNative({ OS: "ios", isTV: true });
    await renderLayout();
    const rendered = { ...mockTriggerRenders };
    expect(Object.keys(rendered).length).toBeGreaterThan(0);

    await navigate(["(auth)", "(tabs)", "(search)"]);
    await navigate(["(auth)", "(tabs)", "(libraries)"]);

    expect(mockTriggerRenders).toEqual(rendered);
  });

  test("the tabs group's index route redirects Home without mounting the tabs", async () => {
    await renderLayout(["(auth)", "(tabs)"]);

    expect(screen.getByText("redirect:/(auth)/(tabs)/(home)")).toBeTruthy();
    expect(Object.keys(mockTriggerRenders)).toHaveLength(0);
    expect(Object.keys(mockMobileScreenRenders)).toHaveLength(0);
  });

  test("on TV the Menu key is intercepted only off the home tab root", async () => {
    stubReactNative({ isTV: true });
    await renderLayout();

    const disable = jest.mocked(disableTVMenuKeyInterception);
    const enable = jest.mocked(enableTVMenuKeyInterception);
    expect(disable).toHaveBeenCalledTimes(1);
    expect(enable).not.toHaveBeenCalled();

    await navigate(["(auth)", "(tabs)", "(search)"]);

    expect(enable).toHaveBeenCalledTimes(1);
    expect(disable).toHaveBeenCalledTimes(1);

    await navigate(["(auth)", "(tabs)", "(home)"]);

    expect(disable).toHaveBeenCalledTimes(2);
    expect(enable).toHaveBeenCalledTimes(1);
  });

  test("on Android TV renders the TV tab bar on a tab route", async () => {
    stubReactNative({ OS: "android", isTV: true });
    await renderLayout();

    expect(screen.getByText("tv-nav-bar")).toBeTruthy();
    expect(Object.keys(mockTriggerRenders)).toHaveLength(0);
  });

  test("on Android TV the tabs group's index route redirects Home without mounting the TV tab bar", async () => {
    stubReactNative({ OS: "android", isTV: true });
    await renderLayout(["(auth)", "(tabs)"]);

    expect(screen.getByText("redirect:/(auth)/(tabs)/(home)")).toBeTruthy();
    expect(screen.queryByText("tv-nav-bar")).toBeNull();
  });

  test("on Android mobile and Android TV requires double back press on Home to exit", async () => {
    type BackPressHandler = Parameters<typeof BackHandler.addEventListener>[1];
    const handlers: BackPressHandler[] = [];
    const pressBack = () =>
      handlers.at(-1)?.({} as Parameters<BackPressHandler>[0]);
    const addSpy = jest
      .spyOn(BackHandler, "addEventListener")
      .mockImplementation((_event, handler) => {
        handlers.push(handler);
        return {
          remove: () => {
            const index = handlers.indexOf(handler);
            if (index !== -1) handlers.splice(index, 1);
          },
        };
      });
    const exitSpy = jest
      .spyOn(BackHandler, "exitApp")
      .mockImplementation(() => {});

    try {
      for (const isTV of [false, true]) {
        handlers.length = 0;
        exitSpy.mockClear();
        jest.mocked(toast.info).mockClear();
        stubReactNative({ OS: "android", isTV });

        await renderLayout(["(auth)", "(tabs)", "(home)"]);
        expect(handlers).toHaveLength(1);

        // First press prompts instead of exiting.
        expect(pressBack()).toBe(true);
        expect(toast.info).toHaveBeenCalledWith(
          "home.press_back_again_to_exit",
          expect.objectContaining({
            id: HOME_EXIT_TOAST_ID,
            closeButton: false,
            ...(isTV ? { position: "bottom-center" } : {}),
          }),
        );
        expect(exitSpy).not.toHaveBeenCalled();

        // Leaving Home unregisters the exit guard.
        await navigate(["(auth)", "(tabs)", "(libraries)"]);
        expect(handlers).toHaveLength(0);

        // Returning to Home requires a fresh pair of back presses.
        await navigate(["(auth)", "(tabs)", "(home)"]);
        expect(handlers).toHaveLength(1);
        expect(pressBack()).toBe(true);
        expect(exitSpy).not.toHaveBeenCalled();
        expect(pressBack()).toBe(true);
        expect(exitSpy).toHaveBeenCalledTimes(1);
      }
    } finally {
      addSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});
