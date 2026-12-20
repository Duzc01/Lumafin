import { fireEvent, render, screen } from "@testing-library/react-native";
import type { AppUpdateController } from "@/hooks/useAppUpdate";
import { stubReactNative } from "@/test-utils/reactNative";
import { TVAppUpdateOption } from "./TVAppUpdateOption";

const mockCheck = jest.fn();
const mockInstall = jest.fn();
const mockUpdateSettings = jest.fn();

let mockSettings: {
  updateProxyEnabled: boolean;
  updateProxyUrl: string;
  tvTypographyScale: string;
};
let mockState: AppUpdateController;

jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({ resetTimer: jest.fn() }),
}));
jest.mock("@/utils/atoms/settings", () => ({
  TVTypographyScale: {
    Small: "small",
    Default: "default",
    Large: "large",
    ExtraLarge: "extraLarge",
  },
  useSettings: () => ({
    settings: mockSettings,
    updateSettings: mockUpdateSettings,
    pluginSettings: undefined,
  }),
}));

const baseState = () => ({
  status: "idle" as const,
  channel: "developer" as const,
  update: null,
  error: null,
  progress: null,
  activeProxyUrl: null,
  check: mockCheck,
  install: mockInstall,
});

describe("TVAppUpdateOption", () => {
  const devFlag = __DEV__;

  beforeEach(() => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    stubReactNative({ OS: "android", isTV: true });
    mockCheck.mockReset();
    mockInstall.mockReset();
    mockUpdateSettings.mockReset();
    mockSettings = {
      updateProxyEnabled: false,
      updateProxyUrl: "",
      tvTypographyScale: "default",
    };
    mockState = baseState();
  });

  afterAll(() => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = devFlag;
  });

  test("renders check for updates and proxy toggle on Android TV release builds", async () => {
    await render(<TVAppUpdateOption controller={mockState} />);

    expect(
      screen.getByText("home.settings.user_info.check_for_updates"),
    ).toBeTruthy();
    expect(
      screen.getByText("home.settings.user_info.update_proxy_enabled"),
    ).toBeTruthy();
    expect(
      screen.queryByText("home.settings.user_info.update_proxy_url"),
    ).toBeNull();

    await fireEvent.press(
      screen.getByText("home.settings.user_info.update_proxy_enabled"),
    );
    expect(mockUpdateSettings).toHaveBeenCalledWith({
      updateProxyEnabled: true,
    });
  });

  test("shows proxy URL input when enabled and saves normalized URL on blur", async () => {
    mockSettings = {
      ...mockSettings,
      updateProxyEnabled: true,
    };
    await render(<TVAppUpdateOption controller={mockState} />);

    const input = screen.getByPlaceholderText(
      "home.settings.user_info.update_proxy_url_placeholder",
    );
    await fireEvent.changeText(input, "gh-proxy.com");
    await fireEvent(input, "blur");

    expect(mockUpdateSettings).toHaveBeenCalledWith({
      updateProxyUrl: "https://gh-proxy.com/",
    });
  });

  test("shows validation hint for malformed proxy URL and active proxy label when valid", async () => {
    mockSettings = {
      ...mockSettings,
      updateProxyEnabled: true,
      updateProxyUrl: "not-valid",
    };
    const { rerender } = await render(
      <TVAppUpdateOption controller={mockState} />,
    );

    expect(
      screen.getByText("home.settings.user_info.update_proxy_invalid"),
    ).toBeTruthy();

    mockSettings = {
      ...mockSettings,
      updateProxyEnabled: true,
      updateProxyUrl: "https://gh-proxy.com/",
    };
    mockState = {
      ...baseState(),
      activeProxyUrl: "https://gh-proxy.com/",
    };
    await rerender(<TVAppUpdateOption controller={mockState} />);

    expect(
      screen.getByText(
        "home.settings.user_info.developer_channel · home.settings.user_info.update_proxy_active",
      ),
    ).toBeTruthy();
  });

  test("is hidden on non-TV, iOS, and debug builds", async () => {
    const { rerender } = await render(
      <TVAppUpdateOption controller={mockState} />,
    );
    expect(
      screen.queryByText("home.settings.user_info.check_for_updates"),
    ).toBeTruthy();

    stubReactNative({ OS: "android", isTV: false });
    await rerender(<TVAppUpdateOption controller={mockState} />);
    expect(
      screen.queryByText("home.settings.user_info.check_for_updates"),
    ).toBeNull();

    stubReactNative({ OS: "ios", isTV: true });
    await rerender(<TVAppUpdateOption controller={mockState} />);
    expect(
      screen.queryByText("home.settings.user_info.check_for_updates"),
    ).toBeNull();

    stubReactNative({ OS: "android", isTV: true });
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    await rerender(<TVAppUpdateOption controller={mockState} />);
    expect(
      screen.queryByText("home.settings.user_info.check_for_updates"),
    ).toBeNull();
  });
});
