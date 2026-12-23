import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AppState, BackHandler, Platform } from "react-native";
import { toast } from "sonner-native";
import { HOME_EXIT_CONFIRM_WINDOW_MS } from "@/constants/Values";

export const HOME_EXIT_TOAST_ID = "home-exit-confirm";

/**
 * Requires a second back press within HOME_EXIT_CONFIRM_WINDOW_MS on the Home
 * tab root before exiting on Android (phone/tablet and Android TV).
 *
 * iOS has no hardware back button, and tvOS exits natively from Home when menu
 * key interception is disabled (see `useTVHomeBackHandler`).
 */
export function useHomeExitBackHandler(isOnHomeRoot: boolean) {
  const { t } = useTranslation();
  const lastBackPressAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (Platform.OS !== "android" || !isOnHomeRoot) return;

    const resetPendingExit = () => {
      if (lastBackPressAtRef.current !== null) {
        lastBackPressAtRef.current = null;
        toast.dismiss(HOME_EXIT_TOAST_ID);
      }
    };

    const backSubscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        const now = Date.now();
        const lastPress = lastBackPressAtRef.current;

        if (
          lastPress !== null &&
          now - lastPress <= HOME_EXIT_CONFIRM_WINDOW_MS
        ) {
          lastBackPressAtRef.current = null;
          toast.dismiss(HOME_EXIT_TOAST_ID);
          BackHandler.exitApp();
          return true;
        }

        lastBackPressAtRef.current = now;
        toast.info(t("home.press_back_again_to_exit"), {
          id: HOME_EXIT_TOAST_ID,
          duration: HOME_EXIT_CONFIRM_WINDOW_MS,
          closeButton: false,
          ...(Platform.isTV ? { position: "bottom-center" as const } : {}),
        });
        return true;
      },
    );

    const appStateSubscription = AppState.addEventListener(
      "change",
      (nextState) => {
        if (nextState !== "active") {
          resetPendingExit();
        }
      },
    );

    return () => {
      backSubscription.remove();
      appStateSubscription.remove();
      resetPendingExit();
    };
  }, [isOnHomeRoot, t]);
}
