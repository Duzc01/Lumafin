import React from "react";
import { useTranslation } from "react-i18next";
import { Animated, Pressable, View } from "react-native";
import { Text } from "@/components/common/Text";
import { HillsTheme } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { scaleSize } from "@/utils/scaleSize";
import { useTVFocusAnimation } from "../hooks/useTVFocusAnimation";

export interface TVSettingsToggleProps {
  label: string;
  description?: string;
  value: boolean;
  onToggle: (value: boolean) => void;
  disabled?: boolean;
  /**
   * Locked by the Streamyfin plugin. Distinct from `disabled` because the row
   * has to say *why*: an admin-locked setting is dropped on write and overridden
   * on read, so without a visible reason it just looks like a broken toggle.
   */
  disabledByAdmin?: boolean;
}

export const TVSettingsToggle: React.FC<TVSettingsToggleProps> = ({
  label,
  description,
  value,
  onToggle,
  disabled,
  disabledByAdmin,
}) => {
  const { t } = useTranslation();
  const isDisabled = disabled || disabledByAdmin;
  const typography = useScaledTVTypography();
  const { focused, handleFocus, handleBlur, animatedStyle } =
    useTVFocusAnimation({ scaleAmount: 1.02 });

  return (
    <Pressable
      accessibilityRole='switch'
      accessibilityLabel={label}
      accessibilityHint={description}
      accessibilityState={{ checked: value, disabled: Boolean(isDisabled) }}
      onPress={() => onToggle(!value)}
      onFocus={handleFocus}
      onBlur={handleBlur}
      disabled={isDisabled}
      focusable={!isDisabled}
    >
      <Animated.View
        style={[
          animatedStyle,
          {
            backgroundColor: focused
              ? HillsTheme.surfaceElevated
              : HillsTheme.surface,
            borderWidth: focused ? scaleSize(2) : 1,
            borderColor: focused
              ? HillsTheme.accentSolid
              : HillsTheme.borderSubtle,
            borderRadius: scaleSize(14),
            paddingVertical: scaleSize(16),
            paddingHorizontal: scaleSize(24),
            marginBottom: scaleSize(10),
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            opacity: isDisabled ? 0.4 : 1,
          },
        ]}
      >
        <View style={{ flex: 1, marginRight: scaleSize(16) }}>
          <Text style={{ fontSize: typography.body, color: "#FFFFFF" }}>
            {label}
          </Text>
          {description && (
            <Text
              style={{
                fontSize: typography.callout,
                color: HillsTheme.textSecondary,
                marginTop: scaleSize(4),
              }}
            >
              {description}
            </Text>
          )}
          {disabledByAdmin && (
            <Text
              style={{
                fontSize: typography.callout,
                color: "#EF4444",
                marginTop: scaleSize(2),
              }}
            >
              {t("home.settings.disabled_by_admin")}
            </Text>
          )}
        </View>
        <View
          style={{
            width: scaleSize(56),
            height: scaleSize(32),
            borderRadius: scaleSize(16),
            backgroundColor: value ? "#FFFFFF" : "#4B5563",
            justifyContent: "center",
            paddingHorizontal: scaleSize(2),
          }}
        >
          <View
            style={{
              width: scaleSize(28),
              height: scaleSize(28),
              borderRadius: scaleSize(14),
              backgroundColor: value ? "#000000" : "#FFFFFF",
              alignSelf: value ? "flex-end" : "flex-start",
            }}
          />
        </View>
      </Animated.View>
    </Pressable>
  );
};
