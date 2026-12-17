/** Parts that the project's entries and the group section share. */
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, type useToast } from "@getpaseo/plugin/client/ui";
import { Component, type ReactNode, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Styles } from "./memory-panel";

type Theme = PluginWorkspacePanelProps["theme"];

export function SmallButton({
  styles,
  theme,
  icon,
  label,
  accessibilityLabel,
  danger,
  disabled,
  onPress,
}: {
  styles: Styles;
  theme: Theme;
  icon: string;
  label: string;
  accessibilityLabel: string;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, disabled ? { opacity: 0.5 } : null]}
    >
      <Icon name={icon} size={12} color={danger ? theme.colors.statusDanger : theme.colors.foreground} />
      <Text style={danger ? styles.dangerText : styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

export function showChangeToast(toast: ReturnType<typeof useToast>, undoSaved: boolean | undefined, message: string) {
  if (undoSaved === false) {
    toast.show("Change saved, but it can't be undone.", { variant: "warning" });
  } else {
    toast.show(message, { variant: "success" });
  }
}

/** A row that opens on press to show more. */
export function Expandable({
  styles,
  theme,
  open,
  onToggle,
  label,
  head,
  children,
}: {
  styles: Styles;
  theme: Theme;
  open: boolean;
  onToggle: () => void;
  label: string;
  head: ReactNode;
  children: ReactNode;
}) {
  return (
    <View style={styles.entry}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={onToggle}
        style={styles.entryHead}
      >
        <View style={styles.chevron}>
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
        </View>
        <View style={styles.entryHeadBody}>{head}</View>
      </Pressable>
      {open ? <View style={styles.expanded}>{children}</View> : null}
    </View>
  );
}

export function SectionTitle({ styles, children }: { styles: Styles; children: string }) {
  return (
    <Text style={styles.sectionTitle} accessibilityRole="header">
      {children}
    </Text>
  );
}

/** Runs one task at a time. The ref stops a second press that comes before the button is drawn as disabled. */
export function useBusy(): [boolean, (task: () => Promise<void>) => void] {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = async (task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await task();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return [busy, (task) => void run(task)];
}

/** Keeps a crash in the group's part away from the project's entries and the chat row. */
export class GroupBoundary extends Component<{ fallback: (retry: () => void) => ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("[project-memory] the group's part crashed", error);
  }

  render() {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children;
  }
}
