import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import type { SavedServer } from "@/utils/secureCredentials";

/**
 * Covers `app/(auth)/settings.tv.tsx`, the TV settings tab root.
 * Expo Router would turn a spec under `app/` into a route.
 */

jest.mock("@/components/tv", () => ({
  TVBelowTabBar: ({ children }: { children: React.ReactNode }) => children,
  TVCustomHeadersSection: () => null,
  TVLogoutButton: () => null,
  TVSectionHeader: () => null,
  // The rows render for real: a mock that returns null hides the native prop
  // `hasTVPreferredFocus` lands on, which is the whole point of the spec below.
  // Why that prop matters on a tab root: docs/conventions/tv.md.
  TVSettingsOptionButton: jest.requireActual(
    "@/components/tv/settings/TVSettingsOptionButton",
  ).TVSettingsOptionButton,
  TVSettingsRow: jest.requireActual("@/components/tv/settings/TVSettingsRow")
    .TVSettingsRow,
  TVSettingsStepper: jest.requireActual(
    "@/components/tv/settings/TVSettingsStepper",
  ).TVSettingsStepper,
  TVSettingsTextInput: jest.requireActual(
    "@/components/tv/settings/TVSettingsTextInput",
  ).TVSettingsTextInput,
  TVSettingsToggle: jest.requireActual(
    "@/components/tv/settings/TVSettingsToggle",
  ).TVSettingsToggle,
  useTVBelowTabBarContentTop: () => 0,
}));
jest.mock("@/components/login/TVPasswordEntryModal", () => ({
  TVPasswordEntryModal: () => null,
}));
/** Saved servers the screen reads; the current one lists other accounts. */
let mockServers: SavedServer[] = [];
let mockSyncPlayAvailable = true;
/** What the PIN prompt was last rendered with. */
let mockPinPrompt: { visible: boolean; onClose: () => void } | null = null;
const mockShowUserSwitchModal = jest.fn();
const mockRequestTVFocus = jest.fn();
const mockShowOptions = jest.fn();
const mockUpdateAccountPrivacy = jest.fn();
const mockUpdateSettings = jest.fn();
const mockCheckForUpdate = jest.fn();
let mockPluginSettings: Record<string, { locked: boolean }> | undefined;
let mockSettingsOverrides: Record<string, unknown> = {};

jest.mock("@/components/login/TVPINEntryModal", () => ({
  TVPINEntryModal: (props: { visible: boolean; onClose: () => void }) => {
    mockPinPrompt = props;
    return null;
  },
}));
jest.mock("@/utils/requestTVFocus", () => ({
  requestTVFocus: (view: unknown) => mockRequestTVFocus(view),
}));
// Jest's host view has no codegen command to clear native focus destinations.
jest.mock("react-native/Libraries/Components/View/ViewNativeComponent", () => ({
  __esModule: true,
  default: "RCTView",
  Commands: { setDestinations: jest.fn() },
}));
jest.mock(
  "react-native-mmkv",
  () => jest.requireActual("@/test-utils/mmkv").mmkvModule,
);
// The settings only read its table of bitrates. The component pulls in the
// bottom sheet, which needs the native worklets.
jest.mock("@/components/BitrateSelector", () => ({
  BITRATES: [{ key: "Max", value: undefined }],
}));
jest.mock("@/utils/atoms/settings", () => {
  const settingsModule = jest
    .requireActual("@/test-utils/settings")
    .makeSettingsModule();
  return {
    ...jest.requireActual("@/utils/atoms/settings"),
    ...settingsModule,
    useSettings: () => ({
      settings: {
        ...settingsModule.useSettings().settings,
        ...mockSettingsOverrides,
      },
      updateSettings: mockUpdateSettings,
      pluginSettings: mockPluginSettings,
    }),
  };
});
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    ...jest.requireActual("@/test-utils/jellyfinProvider")
      .jellyfinProviderModule,
    cacheVersionAtom: atom(0),
    useJellyfin: () => ({}),
  };
});
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: mockSyncPlayAvailable }),
}));
jest.mock("@/providers/AudioStorage", () => ({ clearCache: jest.fn() }));
jest.mock("@/hooks/useMediaPreferences", () => ({
  useMediaPreferences: () => ({ cultures: [] }),
}));
jest.mock("@/hooks/useTVOptionModal", () => ({
  useTVOptionModal: () => ({ showOptions: mockShowOptions }),
}));
jest.mock("@/hooks/useTVUserSwitchModal", () => ({
  useTVUserSwitchModal: () => ({
    showUserSwitchModal: mockShowUserSwitchModal,
  }),
}));
jest.mock("@/i18n", () => ({ APP_LANGUAGES: [] }));
jest.mock("@/utils/secureCredentials", () => ({
  getPreviousServers: () => mockServers,
  updateAccountPrivacy: (...args: unknown[]) =>
    mockUpdateAccountPrivacy(...args),
}));
jest.mock("@/utils/topshelf/cache", () => ({
  clearTopShelfCacheSafely: jest.fn(),
}));
jest.mock("@/utils/appUpdates", () => ({
  ...jest.requireActual("@/utils/appUpdates"),
  checkForUpdate: () => mockCheckForUpdate(),
}));
// The Auto quality rows format their labels with the language.
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

stubReactNative({ OS: "android", isTV: true });
const SettingsTV = jest.requireActual("@/app/(auth)/settings.tv").default;

/** The test api's server, with the signed-in user and a second, PIN protected account. */
const serverWithTwoAccounts = (): SavedServer => ({
  address: "https://jellyfin.example.com",
  accounts: [
    { userId: "user-1", username: "me", securityType: "none", savedAt: 1 },
    { userId: "user-2", username: "kid", securityType: "pin", savedAt: 2 },
  ],
});

const preferredFocusNodes = (container: {
  queryAll: (
    predicate: (node: {
      type: unknown;
      props: Record<string, unknown>;
    }) => boolean,
  ) => unknown[];
}) =>
  container.queryAll(
    (node) =>
      typeof node.type === "string" && node.props.hasTVPreferredFocus === true,
  );

/** Every string a rendered element holds, its children's included. */
const textsOf = (node: unknown): string[] => {
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(textsOf);
  const children = (node as { props?: { children?: unknown } } | null)?.props
    ?.children;
  return children === undefined ? [] : textsOf(children);
};

beforeEach(() => {
  mockServers = [];
  mockSyncPlayAvailable = true;
  mockPinPrompt = null;
  mockShowUserSwitchModal.mockReset();
  mockRequestTVFocus.mockReset();
  mockShowOptions.mockReset();
  mockUpdateAccountPrivacy.mockReset();
  mockUpdateSettings.mockReset();
  mockCheckForUpdate.mockReset();
  mockPluginSettings = undefined;
  mockSettingsOverrides = {};
});

describe("TV settings tab", () => {
  test("switches categories on remote focus and keeps the tabs mounted", async () => {
    const { getByRole, getByText, queryByText, getAllByRole, container } =
      await render(<SettingsTV />, { wrapper: QueryWrapper });
    expect(getAllByRole("tab")).toHaveLength(7);
    getByRole("tab", {
      name: "home.settings.tv.categories.account",
      selected: true,
    });
    const playback = getByRole("tab", {
      name: "home.settings.tv.categories.playback",
    });
    expect(queryByText("home.settings.other.resume_dialog")).toBeNull();

    await fireEvent(playback, "focus");
    expect(playback.props.accessibilityState.selected).toBe(true);
    expect(getByText("home.settings.other.resume_dialog")).toBeTruthy();
    expect(queryByText("home.settings.switch_user.switch_user")).toBeNull();
    expect(preferredFocusNodes(container)).toHaveLength(0);

    await fireEvent.press(
      getByRole("tab", { name: "home.settings.tv.categories.subtitles" }),
    );
    expect(getByText("home.settings.subtitles.subtitle_font")).toBeTruthy();
    expect(
      getByText("home.settings.plugins.opensubtitles_enabled"),
    ).toBeTruthy();
    expect(queryByText("home.settings.other.resume_dialog")).toBeNull();
  });

  test("shows the administrator lock on the episode artwork switch", async () => {
    mockPluginSettings = { useEpisodeImagesForNextUp: { locked: true } };
    const { getByRole, getByText } = await render(<SettingsTV />, {
      wrapper: QueryWrapper,
    });
    await fireEvent(
      getByRole("tab", { name: "home.settings.tv.categories.appearance" }),
      "focus",
    );

    expect(getByText("home.settings.disabled_by_admin")).toBeTruthy();
    await fireEvent.press(
      getByText("home.settings.appearance.use_episode_images_next_up"),
    );
    expect(mockUpdateSettings).not.toHaveBeenCalled();
  });

  test("makes clear when server home sections control the upcoming and merged rows", async () => {
    mockSettingsOverrides = { home: { sections: [] } };
    const { getByRole, getByText, getAllByText } = await render(
      <SettingsTV />,
      {
        wrapper: QueryWrapper,
      },
    );
    await fireEvent(
      getByRole("tab", { name: "home.settings.tv.categories.appearance" }),
      "focus",
    );

    expect(
      getAllByText("home.settings.tv.server_home_sections_hint"),
    ).toHaveLength(2);
    await fireEvent.press(
      getByText("home.settings.appearance.show_upcoming_on_home"),
    );
    await fireEvent.press(
      getByText("home.settings.appearance.merge_next_up_continue_watching"),
    );
    expect(mockUpdateSettings).not.toHaveBeenCalled();
  });

  test("keeps the update check result when switching away from System", async () => {
    const devFlag = __DEV__;
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    mockCheckForUpdate.mockResolvedValue({ status: "up-to-date" });
    try {
      const { getByRole, getByText, findByText, queryByText } = await render(
        <SettingsTV />,
        { wrapper: QueryWrapper },
      );
      const system = getByRole("tab", {
        name: "home.settings.tv.categories.system",
      });
      await fireEvent(system, "focus");
      await fireEvent.press(
        getByText("home.settings.user_info.check_for_updates"),
      );
      await findByText("home.settings.user_info.update_up_to_date");

      await fireEvent(
        getByRole("tab", { name: "home.settings.tv.categories.account" }),
        "focus",
      );
      expect(
        queryByText("home.settings.user_info.check_for_updates"),
      ).toBeNull();
      await fireEvent(system, "focus");

      expect(
        getByText("home.settings.user_info.update_up_to_date"),
      ).toBeTruthy();
      expect(mockCheckForUpdate).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as { __DEV__?: boolean }).__DEV__ = devFlag;
    }
  });

  // Swiping across the tvOS tab bar landed on the first settings row. The row
  // rendered with `isFirst` set hasTVPreferredFocus, and a tab root that sets
  // it pulls the focus off the bar as the tab first mounts. The rule is in
  // docs/conventions/tv.md.
  test("leaves the initial focus on the tab bar", async () => {
    const { container, getByText } = await render(<SettingsTV />, {
      wrapper: QueryWrapper,
    });

    getByText("syncplay.ignore_wait");
    getByText("home.settings.security.inactivity_timeout.title");

    expect(preferredFocusNodes(container)).toHaveLength(0);
  });

  // Each of the first rows set it in its own configuration: Switch user with a
  // second account, inactivity without SyncPlay. One configuration only
  // guarded the SyncPlay row.
  test("leaves it there with another account and without SyncPlay", async () => {
    mockServers = [serverWithTwoAccounts()];
    mockSyncPlayAvailable = false;
    const { container, getByText } = await render(<SettingsTV />, {
      wrapper: QueryWrapper,
    });

    getByText("home.settings.switch_user.switch_user");
    getByText("home.settings.security.inactivity_timeout.title");

    expect(preferredFocusNodes(container)).toHaveLength(0);
  });

  // The PIN prompt is an overlay in this page. The row's hasTVPreferredFocus
  // turned true again as it closed, which handed the focus back; without it
  // the focus stayed nowhere once the prompt went away.
  test("gives the focus back to Switch user when the PIN prompt closes", async () => {
    mockServers = [serverWithTwoAccounts()];
    const { getByText } = await render(<SettingsTV />, {
      wrapper: QueryWrapper,
    });

    await fireEvent.press(getByText("home.settings.switch_user.switch_user"));
    const { onAccountSelect } = mockShowUserSwitchModal.mock.calls[0][2];
    await act(async () => {
      await onAccountSelect(mockServers[0].accounts[1]);
    });
    expect(mockPinPrompt?.visible).toBe(true);
    expect(mockRequestTVFocus).not.toHaveBeenCalled();

    await act(async () => {
      mockPinPrompt?.onClose();
    });

    await waitFor(() => expect(mockPinPrompt?.visible).toBe(false));
    expect(mockRequestTVFocus).toHaveBeenCalledTimes(1);
    // The row that opened the prompt, not just any view.
    expect(
      textsOf(mockRequestTVFocus.mock.calls[0][0]?.props?.children),
    ).toContain("home.settings.switch_user.switch_user");
  });

  test("hides private accounts until the settings title is pressed 7 times", async () => {
    mockServers = [
      {
        address: "https://jellyfin.example.com",
        accounts: [
          {
            userId: "user-1",
            username: "me",
            securityType: "none",
            savedAt: 1,
          },
          {
            userId: "user-2",
            username: "secret",
            securityType: "none",
            savedAt: 2,
            isPrivate: true,
          },
        ],
      },
    ];
    const { getByTestId, queryByText, getByText } = await render(
      <SettingsTV />,
      {
        wrapper: QueryWrapper,
      },
    );

    expect(queryByText("secret")).toBeNull();
    const title = getByTestId("tv-settings-title");
    expect(title.props.focusable).toBe(true);

    for (let index = 0; index < 7; index += 1) {
      await fireEvent.press(title);
    }

    expect(getByText("servers.private_mode_banner")).toBeTruthy();
    expect(getByText("secret")).toBeTruthy();

    await fireEvent.press(getByText("home.settings.switch_user.switch_user"));
    expect(mockShowUserSwitchModal).toHaveBeenCalledTimes(1);
    expect(
      mockShowUserSwitchModal.mock.calls[0][0].accounts.map(
        (account: { username: string }) => account.username,
      ),
    ).toEqual(["me", "secret"]);
  });
});
