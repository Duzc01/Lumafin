import { render } from "@testing-library/react-native";
import { BackHandler } from "react-native";
import { toast } from "sonner-native";
import { HOME_EXIT_CONFIRM_WINDOW_MS } from "@/constants/Values";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import {
  HOME_EXIT_TOAST_ID,
  useHomeExitBackHandler,
} from "./useHomeExitBackHandler";

type BackPressHandler = Parameters<typeof BackHandler.addEventListener>[1];

const Harness = ({ isOnHomeRoot }: { isOnHomeRoot: boolean }) => {
  useHomeExitBackHandler(isOnHomeRoot);
  return null;
};

describe("useHomeExitBackHandler", () => {
  let activeBackHandler: BackPressHandler | null = null;
  let addListenerSpy: jest.SpyInstance;
  let exitAppSpy: jest.SpyInstance;
  const pressBack = () =>
    activeBackHandler?.({} as Parameters<BackPressHandler>[0]);

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-23T12:00:00.000Z"));
    activeBackHandler = null;
    stubReactNative({ OS: "android", isTV: false });

    addListenerSpy = jest
      .spyOn(BackHandler, "addEventListener")
      .mockImplementation((_event, handler) => {
        activeBackHandler = handler;
        return {
          remove: () => {
            if (activeBackHandler === handler) {
              activeBackHandler = null;
            }
          },
        };
      });
    exitAppSpy = jest
      .spyOn(BackHandler, "exitApp")
      .mockImplementation(() => {});
  });

  afterEach(() => {
    addListenerSpy.mockRestore();
    exitAppSpy.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
    stubReactNative();
  });

  test("prompts on first back press on Android mobile and exits on second press within 3s", async () => {
    await render(<Harness isOnHomeRoot />);

    expect(activeBackHandler).not.toBeNull();

    // First press shows the confirmation toast and consumes the event.
    expect(pressBack()).toBe(true);
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith("home.press_back_again_to_exit", {
      id: HOME_EXIT_TOAST_ID,
      duration: HOME_EXIT_CONFIRM_WINDOW_MS,
      closeButton: false,
    });
    expect(exitAppSpy).not.toHaveBeenCalled();

    // Second press right at the 3s boundary exits the app.
    jest.advanceTimersByTime(HOME_EXIT_CONFIRM_WINDOW_MS);
    expect(pressBack()).toBe(true);
    expect(toast.dismiss).toHaveBeenCalledWith(HOME_EXIT_TOAST_ID);
    expect(exitAppSpy).toHaveBeenCalledTimes(1);
  });

  test("does not exit if the second press happens after 3s, and starts a new 3s window", async () => {
    await render(<Harness isOnHomeRoot />);

    expect(pressBack()).toBe(true);
    expect(exitAppSpy).not.toHaveBeenCalled();

    jest.advanceTimersByTime(HOME_EXIT_CONFIRM_WINDOW_MS + 1);
    expect(pressBack()).toBe(true);
    expect(exitAppSpy).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(1000);
    expect(pressBack()).toBe(true);
    expect(exitAppSpy).toHaveBeenCalledTimes(1);
  });

  test("prompts at bottom-center on Android TV and exits on second press within 3s", async () => {
    stubReactNative({ OS: "android", isTV: true });
    await render(<Harness isOnHomeRoot />);

    expect(pressBack()).toBe(true);
    expect(toast.info).toHaveBeenCalledWith("home.press_back_again_to_exit", {
      id: HOME_EXIT_TOAST_ID,
      duration: HOME_EXIT_CONFIRM_WINDOW_MS,
      closeButton: false,
      position: "bottom-center",
    });
    expect(exitAppSpy).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1500);
    expect(pressBack()).toBe(true);
    expect(toast.dismiss).toHaveBeenCalledWith(HOME_EXIT_TOAST_ID);
    expect(exitAppSpy).toHaveBeenCalledTimes(1);
  });

  test("resets pending confirmation when navigating away from Home and returning within 3s", async () => {
    const view = await render(<Harness isOnHomeRoot />);

    expect(pressBack()).toBe(true);
    expect(toast.info).toHaveBeenCalledTimes(1);

    await view.rerender(<Harness isOnHomeRoot={false} />);
    expect(activeBackHandler).toBeNull();
    expect(toast.dismiss).toHaveBeenCalledWith(HOME_EXIT_TOAST_ID);

    jest.advanceTimersByTime(1000);
    await view.rerender(<Harness isOnHomeRoot />);
    expect(pressBack()).toBe(true);
    expect(exitAppSpy).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledTimes(2);
  });

  test("resets pending confirmation when the app leaves the foreground", async () => {
    await render(<Harness isOnHomeRoot />);

    expect(pressBack()).toBe(true);
    emitAppState("background");
    expect(toast.dismiss).toHaveBeenCalledWith(HOME_EXIT_TOAST_ID);

    emitAppState("active");
    jest.advanceTimersByTime(1000);
    expect(pressBack()).toBe(true);
    expect(exitAppSpy).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledTimes(2);
  });

  test("does not register a BackHandler when off Home or on iOS/tvOS", async () => {
    await render(<Harness isOnHomeRoot={false} />);
    expect(addListenerSpy).not.toHaveBeenCalled();

    stubReactNative({ OS: "ios", isTV: false });
    await render(<Harness isOnHomeRoot />);
    expect(addListenerSpy).not.toHaveBeenCalled();

    stubReactNative({ OS: "ios", isTV: true });
    await render(<Harness isOnHomeRoot />);
    expect(addListenerSpy).not.toHaveBeenCalled();
  });
});
