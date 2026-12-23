import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { type SavePolicy, memorySettings } from "../shared/settings";
import { canShowGroupsIcon } from "./host";

const POLICIES: readonly { value: SavePolicy; label: string; hint: string }[] = [
  {
    value: "careful",
    label: "Careful",
    hint: "Save decisions, verified facts, unfinished work and problems agents ran into.",
  },
  {
    value: "liberal",
    label: "Liberal",
    hint: "Save anything agents think will help in future sessions.",
  },
];

export function SettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(memorySettings);
  const [showDetails, setShowDetails] = useState(false);
  const styles = useMemo(
    () => ({
      screen: { flex: 1, padding: layout.compact ? 16 : 24, gap: 16, backgroundColor: theme.colors.surface0 },
      scroll: { flex: 1, backgroundColor: theme.colors.surface0 },
      scrollContent: { padding: layout.compact ? 16 : 24, gap: 24 },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 16 },
      body: { flex: 1, gap: 4 },
      title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      hint: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 },
      heading: { color: theme.colors.foreground, fontSize: 16, fontWeight: "600" as const },
      panel: {
        paddingHorizontal: layout.compact ? 12 : 16,
        backgroundColor: theme.colors.surface1,
        borderRadius: 8,
      },
      entry: { paddingVertical: 14, gap: 8 },
      divider: { height: 1, backgroundColor: theme.colors.border },
      disclosure: { alignSelf: "flex-start" as const, paddingVertical: 4 },
      link: { color: theme.colors.foreground, fontSize: 13, textDecorationLine: "underline" as const },
      policies: { flexDirection: layout.compact ? "column" as const : "row" as const, gap: 10 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
      track: { width: 44, height: 26, borderRadius: 13, padding: 3, justifyContent: "center" as const },
      knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: theme.colors.surface0 },
      section: { gap: 8 },
      option: {
        flexDirection: "row" as const,
        alignItems: "flex-start" as const,
        gap: 10,
        padding: 12,
        ...(!layout.compact && { flex: 1 }),
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      optionOn: { borderColor: theme.colors.accent },
      radio: {
        width: 16,
        height: 16,
        borderRadius: 8,
        borderWidth: 2,
        borderColor: theme.colors.foregroundMuted,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        marginTop: 2,
      },
      radioOn: { borderColor: theme.colors.accent },
      radioDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.accent },
    }),
    [theme, layout.compact],
  );

  if (settings.status === "loading") return <View style={styles.screen} />;
  if (settings.status !== "ready") {
    return (
      <View style={styles.screen}>
        <Text style={styles.error}>Settings unavailable: {settings.error}</Text>
      </View>
    );
  }

  const policy = settings.values.savePolicy;
  const choose = (savePolicy: SavePolicy) => {
    if (savePolicy !== policy) void settings.save({ ...settings.values, savePolicy }, settings.revision);
  };
  const switchRow = (
    key: "backgroundAgents" | "autoRefresh" | "turnOffClaudeMemory" | "turnOffCodexMemory" | "groupsShortcut",
    label: string,
    hint?: string,
    accessibilityLabel = label,
  ) => {
    const checked = settings.values[key];
    return (
      <View style={styles.row}>
        <View style={styles.body}>
          <Text style={styles.title}>{label}</Text>
          {hint ? <Text style={styles.hint}>{hint}</Text> : null}
        </View>
        <Pressable
          hitSlop={8}
          accessibilityRole="switch"
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={hint}
          accessibilityState={{ checked, disabled: settings.saving }}
          disabled={settings.saving}
          onPress={() => void settings.save({ ...settings.values, [key]: !checked }, settings.revision)}
          style={[
            styles.track,
            { backgroundColor: checked ? theme.colors.accent : theme.colors.border, alignItems: checked ? "flex-end" : "flex-start" },
          ]}
        >
          <View style={styles.knob} />
        </Pressable>
      </View>
    );
  };

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      {settings.saveError ? <Text accessibilityRole="alert" style={styles.error}>{settings.saveError}</Text> : null}
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>Save policy</Text>
        <View style={styles.policies} accessibilityRole="radiogroup" accessibilityLabel="Save policy">
          {POLICIES.map((option) => {
            const selected = option.value === policy;
            return (
              <Pressable
                key={option.value}
                hitSlop={4}
                accessibilityRole="radio"
                accessibilityLabel={`${option.label} save policy`}
                accessibilityHint={option.hint}
                accessibilityState={{ checked: selected, disabled: settings.saving }}
                disabled={settings.saving}
                onPress={() => choose(option.value)}
                style={[styles.option, selected ? styles.optionOn : null]}
              >
                <View style={[styles.radio, selected ? styles.radioOn : null]}>
                  {selected ? <View style={styles.radioDot} /> : null}
                </View>
                <View style={styles.body}>
                  <Text style={styles.title}>
                    {option.label}
                    {option.value === "careful" ? <Text style={styles.hint}> (default)</Text> : null}
                  </Text>
                  <Text style={styles.hint}>{option.hint}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>Agent sessions</Text>
        <View style={styles.panel}>
          <View style={styles.entry}>
            {switchRow(
              "backgroundAgents",
              "Give memory to background agents",
              "Applies from the next session. Subagents can only read memory.",
            )}
          </View>
          <View style={styles.divider} />
          <View style={styles.entry}>
            {switchRow(
              "autoRefresh",
              "Refresh idle agents when memory changes",
              "Reopening a chat removes plugin rows, including Undo, and can stop background work Paseo can’t see. A change in a group can reopen idle agents in all its projects.",
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showDetails }}
              onPress={() => setShowDetails((visible) => !visible)}
              style={styles.disclosure}
              hitSlop={4}
            >
              <Text style={styles.link}>{showDetails ? "Hide refresh details" : "How refresh works"}</Text>
            </Pressable>
            {showDetails ? (
              <View style={styles.section}>
                <Text style={styles.hint}>
                  With refresh off, agents get updates at the next session start. The read tool always returns the latest memory.
                </Text>
                <Text style={styles.hint}>
                  With refresh on, Paseo reopens idle chats a few seconds after a change. It skips background agents,
                  subagents, agents with reported background work and providers that ignore added instructions.
                </Text>
                <Text style={styles.hint}>
                  The first turn after reopening can cost more on long chats because the prompt cache is empty.
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      </View>

      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>Disable provider-native memory</Text>
        <Text style={styles.hint}>
          Turn on a switch to disable that provider’s own memory in future sessions. This also applies in workspaces
          where this plugin has no memory for agents, such as one without a project.
        </Text>
        <View style={styles.panel}>
          <View style={styles.entry}>
            {switchRow("turnOffClaudeMemory", "Claude Code", undefined, "Disable Claude Code native memory")}
          </View>
          <View style={styles.divider} />
          <View style={styles.entry}>
            {switchRow("turnOffCodexMemory", "Codex", "Requires /bin/sh on the Paseo host.", "Disable Codex native memory")}
          </View>
        </View>
      </View>

      {/* Only where the app has icons in the sidebar footer (Paseo 0.22.2 and newer). */}
      {canShowGroupsIcon() ? (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.heading}>Sidebar</Text>
          <View style={styles.panel}>
            <View style={styles.entry}>
              {switchRow(
                "groupsShortcut",
                "Show Groups in the sidebar",
                "Adds an icon at the bottom of the sidebar that opens the Groups settings. Groups are also in the Command Center: Open memory groups.",
              )}
            </View>
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}
