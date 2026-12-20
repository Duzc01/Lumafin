import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { Text } from "@/components/common/Text";
import { useScaledTVTypography } from "@/constants/TVTypography";
import type { AppUpdateController } from "@/hooks/useAppUpdate";
import { normalizeUpdateProxyUrl } from "@/utils/appUpdateProxy";
import { useSettings } from "@/utils/atoms/settings";
import { scaleSize } from "@/utils/scaleSize";
import { TVSettingsOptionButton } from "./TVSettingsOptionButton";
import { TVSettingsTextInput } from "./TVSettingsTextInput";
import { TVSettingsToggle } from "./TVSettingsToggle";

export const TVAppUpdateOption: React.FC<{
  controller: AppUpdateController;
  disabled?: boolean;
}> = ({ controller, disabled = false }) => {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  const { settings, updateSettings, pluginSettings } = useSettings();
  const {
    status,
    channel,
    update,
    error,
    progress,
    activeProxyUrl,
    check,
    install,
  } = controller;

  const proxyEnabled = settings?.updateProxyEnabled === true;
  const savedProxyUrl = settings?.updateProxyUrl ?? "";
  const [proxyUrlInput, setProxyUrlInput] = useState(savedProxyUrl);

  useEffect(() => {
    setProxyUrlInput(savedProxyUrl);
  }, [savedProxyUrl]);

  if (Platform.OS !== "android" || !Platform.isTV || __DEV__) return null;

  const trimmedProxyInput = proxyUrlInput.trim();
  const normalizedProxyInput = trimmedProxyInput
    ? normalizeUpdateProxyUrl(trimmedProxyInput)
    : null;
  const hasInvalidProxyInput =
    proxyEnabled && trimmedProxyInput.length > 0 && !normalizedProxyInput;

  let value = "";
  let busy = false;

  switch (status) {
    case "idle": {
      const parts: string[] = [];
      if (channel === "developer") {
        parts.push(t("home.settings.user_info.developer_channel"));
      }
      if (activeProxyUrl) {
        parts.push(t("home.settings.user_info.update_proxy_active"));
      }
      value = parts.join(" · ");
      break;
    }
    case "checking":
      value = t("home.settings.user_info.update_checking");
      busy = true;
      break;
    case "up-to-date":
      value = t("home.settings.user_info.update_up_to_date");
      break;
    case "available":
      value = update?.version
        ? `${update.version} · ${t("home.settings.user_info.update_available_tap")}`
        : t("home.settings.user_info.update_available_tap");
      break;
    case "installing":
      value =
        progress !== null
          ? t("home.settings.user_info.update_downloading_progress", {
              progress,
            })
          : t("home.settings.user_info.update_downloading");
      busy = true;
      break;
    case "error":
      value =
        error === "install"
          ? t("home.settings.user_info.update_install_error")
          : error === "invalid-proxy"
            ? t("home.settings.user_info.update_proxy_invalid")
            : t("home.settings.user_info.update_check_error");
      break;
  }

  const onPress = () => {
    if (status === "available" || (status === "error" && error === "install")) {
      void install();
    } else if (!busy) {
      void check();
    }
  };

  const commitProxyUrl = () => {
    const trimmed = proxyUrlInput.trim();
    const normalized = normalizeUpdateProxyUrl(trimmed);
    const nextValue = normalized ?? trimmed;
    setProxyUrlInput(nextValue);
    if (nextValue !== savedProxyUrl) {
      updateSettings({ updateProxyUrl: nextValue });
    }
  };

  return (
    <View>
      <TVSettingsOptionButton
        label={t("home.settings.user_info.check_for_updates")}
        value={value}
        onPress={onPress}
        disabled={disabled || busy}
      />
      <TVSettingsToggle
        label={t("home.settings.user_info.update_proxy_enabled")}
        value={proxyEnabled}
        onToggle={(enabled) => updateSettings({ updateProxyEnabled: enabled })}
        disabled={disabled || busy}
        disabledByAdmin={pluginSettings?.updateProxyEnabled?.locked}
      />
      {proxyEnabled && (
        <>
          <TVSettingsTextInput
            label={t("home.settings.user_info.update_proxy_url")}
            value={proxyUrlInput}
            placeholder={t(
              "home.settings.user_info.update_proxy_url_placeholder",
            )}
            onChangeText={setProxyUrlInput}
            onBlur={commitProxyUrl}
            onSubmitEditing={commitProxyUrl}
            keyboardType='url'
            returnKeyType='done'
            disabled={disabled || busy}
            disabledByAdmin={pluginSettings?.updateProxyUrl?.locked}
          />
          <Text
            style={{
              fontSize: typography.callout,
              color: hasInvalidProxyInput ? "#EF4444" : "#9CA3AF",
              marginBottom: scaleSize(10),
              paddingHorizontal: scaleSize(8),
            }}
          >
            {hasInvalidProxyInput
              ? t("home.settings.user_info.update_proxy_invalid")
              : t("home.settings.user_info.update_proxy_url_hint")}
          </Text>
        </>
      )}
    </View>
  );
};
