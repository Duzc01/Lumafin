import { useTranslation } from "react-i18next";
import { ScrollView, TVFocusGuideView } from "react-native";
import { TVTabButton } from "@/components/tv/TVTabButton";
import { scaleSize } from "@/utils/scaleSize";

export type TVSettingsCategory =
  | "account"
  | "appearance"
  | "playback"
  | "audio"
  | "subtitles"
  | "advanced"
  | "system";

interface Props {
  activeCategory: TVSettingsCategory;
  onSelect: (category: TVSettingsCategory) => void;
  disabled?: boolean;
}

export function TVSettingsTabs({ activeCategory, onSelect, disabled }: Props) {
  const { t } = useTranslation();
  const categories = {
    account: t("home.settings.tv.categories.account"),
    appearance: t("home.settings.tv.categories.appearance"),
    playback: t("home.settings.tv.categories.playback"),
    audio: t("home.settings.tv.categories.audio"),
    subtitles: t("home.settings.tv.categories.subtitles"),
    advanced: t("home.settings.tv.categories.advanced"),
    system: t("home.settings.tv.categories.system"),
  } satisfies Record<TVSettingsCategory, string>;

  return (
    <TVFocusGuideView autoFocus trapFocusLeft trapFocusRight>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{
          gap: scaleSize(10),
          paddingHorizontal: scaleSize(4),
          paddingVertical: scaleSize(8),
          alignItems: "center",
        }}
      >
        {(Object.keys(categories) as TVSettingsCategory[]).map((category) => (
          <TVTabButton
            key={category}
            label={categories[category]}
            active={category === activeCategory}
            switchOnFocus
            onSelect={() => onSelect(category)}
            disabled={disabled}
          />
        ))}
      </ScrollView>
    </TVFocusGuideView>
  );
}
