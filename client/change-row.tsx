import { type PluginTimelineItemProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  DECISION_DETAILS_MAX,
  DECISION_TITLE_MAX,
  DECISION_WHY_MAX,
  MEMORY_BODY_MAX,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
  type MemoryType,
  type TimelineRowData,
  getMemoryRpc,
  undoChangeRpc,
  updateDecisionRpc,
  updateMemoryRpc,
} from "../shared/memory";
import { getWorkspaceGroupRpc } from "../shared/groups";
import { EntryDialogs, useEntryDialogs } from "./entry-dialog";
import { changeLabel, errorMessage, oneLine } from "./format";
import { noGroupText, rowCanShare, rowEntry } from "./group-format";
import { GroupBoundary } from "./panel-ui";
import { ROW_UNAVAILABLE } from "./unavailable";

type Theme = PluginTimelineItemProps["theme"];

function useStyles(theme: Theme, compact: boolean) {
  return useMemo(
    () => ({
      card: {
        flexDirection: "row" as const,
        alignItems: "flex-start" as const,
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      body: { flex: 1, gap: 2 },
      label: { color: theme.colors.foreground, fontSize: 12, fontWeight: "600" as const },
      text: { color: theme.colors.foreground, fontSize: 13, lineHeight: 18 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      struck: { textDecorationLine: "line-through" as const, color: theme.colors.foregroundMuted },
      actions: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6, marginTop: 4 },
      button: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 4,
        paddingHorizontal: compact ? 10 : 8,
        paddingVertical: compact ? 7 : 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      },
      buttonText: { color: theme.colors.foreground, fontSize: 12 },
      fieldLabel: { color: theme.colors.foregroundMuted, fontSize: 12 },
      input: {
        color: theme.colors.foreground,
        fontSize: 13,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 6,
        paddingHorizontal: 8,
        paddingVertical: compact ? 8 : 6,
        backgroundColor: theme.colors.surface0,
      },
      tall: { minHeight: 80, textAlignVertical: "top" as const },
    }),
    [theme, compact],
  );
}

type Styles = ReturnType<typeof useStyles>;

function RowButton({
  styles,
  theme,
  icon,
  label,
  accessibilityLabel,
  disabled,
  onPress,
}: {
  styles: Styles;
  theme: Theme;
  icon: string;
  label: string;
  accessibilityLabel: string;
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
      <Icon name={icon} size={12} color={theme.colors.foreground} />
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Field({
  styles,
  theme,
  label,
  value,
  onChange,
  maxLength,
  tall,
  placeholder,
}: {
  styles: Styles;
  theme: Theme;
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  tall?: boolean;
  placeholder?: string;
}) {
  return (
    <View style={{ gap: 2 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        maxLength={maxLength}
        multiline
        placeholder={placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={[styles.input, tall ? styles.tall : null]}
      />
    </View>
  );
}

/** Edit form state. `type` is kept from the fetched memory, since the row doesn't carry the body or type. */
type Draft =
  | { kind: "memory"; title: string; summary: string; body: string; type: MemoryType }
  | { kind: "decision"; title: string; summary: string; body: string };

function iconFor(data: TimelineRowData): string {
  if (data.action === "undo") return "Undo2";
  if (data.action === "delete") return "BookX";
  if (data.action === "still-true") return "CheckCheck";
  return data.kind === "decision" ? "Gavel" : "BookMarked";
}

export function ChangeRow({ theme, layout, item }: PluginTimelineItemProps<TimelineRowData>) {
  const data = item.data;
  const styles = useStyles(theme, layout.compact);
  const toast = useToast();
  const undo = useRpc(undoChangeRpc);
  const getMemory = useRpc(getMemoryRpc);
  const updateMemory = useRpc(updateMemoryRpc);
  const updateDecision = useRpc(updateDecisionRpc);
  const getGroup = useRpc(getWorkspaceGroupRpc);
  const dialogs = useEntryDialogs();
  const [draft, setDraft] = useState<Draft | null>(null);
  // The project the entry was loaded from, so an edit or a delete can't land in another one.
  const [seenKey, setSeenKey] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Optimistic until the server re-appends the row with fresh data.
  const [localUndone, setLocalUndone] = useState(false);
  const [localEdit, setLocalEdit] = useState<{ title: string; summary: string | null; undoSaved?: boolean } | null>(null);

  useEffect(() => {
    setLocalUndone(false);
    setLocalEdit(null);
    setNotice(null);
  }, [data.undone, data.title, data.summary]);

  // Plain state instead of useMutation: a timeline row may render outside a QueryClientProvider.
  async function runUndo() {
    setBusy(true);
    try {
      const result = await undo({ workspaceId: data.workspaceId, changeId: data.changeId });
      if (result.undone) {
        setLocalUndone(true);
        setNotice(null);
      }
      toast.show(result.message, { variant: result.undone && result.undoSaved !== false ? "success" : "warning" });
    } catch (error) {
      toast.error(errorMessage(error, "Could not undo."));
    } finally {
      setBusy(false);
    }
  }

  async function startEdit() {
    setBusy(true);
    setNotice(null);
    try {
      const snapshot = await getMemory({ workspaceId: data.workspaceId });
      if ("unavailable" in snapshot) {
        setNotice(ROW_UNAVAILABLE);
        return;
      }
      setSeenKey(snapshot.project.key);
      if (data.kind === "memory") {
        const entry = snapshot.memories.find((m) => m.id === data.entryId);
        if (!entry) {
          setNotice("This memory no longer exists.");
          return;
        }
        setDraft({ kind: "memory", title: entry.title, summary: entry.description, body: entry.body, type: entry.type });
      } else {
        const entry = snapshot.decisions.find((d) => d.id === data.entryId);
        if (!entry) {
          setNotice("This decision no longer exists.");
          return;
        }
        setDraft({ kind: "decision", title: entry.title, summary: entry.why ?? "", body: entry.details ?? "" });
      }
    } catch (error) {
      toast.error(errorMessage(error, "Could not load the entry."));
    } finally {
      setBusy(false);
    }
  }

  /** The row can be old, so look again what the entry says and whether the project is in a group. */
  async function startShare() {
    setBusy(true);
    setNotice(null);
    try {
      const { workspaceId } = data;
      const snapshot = await getMemory({ workspaceId });
      if ("unavailable" in snapshot) return setNotice(ROW_UNAVAILABLE);
      setSeenKey(snapshot.project.key);
      const item = rowEntry(data.kind, data.entryId, snapshot);
      if (typeof item === "string") return setNotice(item);
      const state = await getGroup({ workspaceId, projectKey: snapshot.project.key });
      if (state.status !== "member") setNotice(noGroupText(state));
      else if (state.notes.status === "failed") setNotice(`Could not load the group's notes: ${state.notes.reason}`);
      else dialogs.open({ mode: "share", group: state.group, item });
    } catch (error) {
      toast.error(errorMessage(error, "Could not load the entry."));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!draft) return;
    setBusy(true);
    try {
      let undoSaved: boolean | undefined;
      if (draft.kind === "memory") {
        const result = await updateMemory({
          workspaceId: data.workspaceId,
          projectKey: seenKey,
          id: data.entryId,
          title: oneLine(draft.title),
          description: oneLine(draft.summary),
          type: draft.type,
          body: draft.body.trim(),
          fromChangeId: data.changeId,
        });
        undoSaved = result.undoSaved;
        setLocalEdit({ undoSaved, title: result.entry.title, summary: result.entry.description });
      } else {
        const result = await updateDecision({
          workspaceId: data.workspaceId,
          projectKey: seenKey,
          id: data.entryId,
          title: oneLine(draft.title),
          why: oneLine(draft.summary) || null,
          details: draft.body.trim() || null,
          fromChangeId: data.changeId,
        });
        undoSaved = result.undoSaved;
        setLocalEdit({ undoSaved, title: result.entry.title, summary: result.entry.why });
      }
      setDraft(null);
      if (undoSaved === false) {
        toast.show("Change saved, but it can't be undone.", { variant: "warning" });
      } else {
        toast.show(`Saved ${data.entryId}`, { variant: "success" });
      }
    } catch (error) {
      toast.error(errorMessage(error, "Could not save."));
    } finally {
      setBusy(false);
    }
  }

  const undone = data.undone || localUndone;
  const shownTitle = localEdit?.title ?? data.title;
  const shownSummary = localEdit ? localEdit.summary : data.summary;
  const label = changeLabel(data.action, data.kind, data.entryId, data.memoryType, data.replaced);
  const canEdit = data.action === "add" || data.action === "update";
  const isMemory = data.kind === "memory";
  const update = (patch: Partial<Draft>) => setDraft((d) => (d ? ({ ...d, ...patch } as Draft) : d));

  return (
    <View style={styles.card}>
      <Icon name={iconFor(data)} size={14} color={undone ? theme.colors.foregroundMuted : theme.colors.accent} />
      <View style={styles.body}>
        <Text style={[styles.label, undone ? styles.struck : null]}>
          {label}
          {undone ? "" : ` in ${data.projectName}`}
        </Text>
        {draft ? (
          <View style={{ gap: 6, marginTop: 4 }}>
            <Field
              styles={styles}
              theme={theme}
              label="Title"
              value={draft.title}
              onChange={(title) => update({ title })}
              maxLength={isMemory ? MEMORY_TITLE_MAX : DECISION_TITLE_MAX}
            />
            <Field
              styles={styles}
              theme={theme}
              label={isMemory ? "Description" : "Why"}
              value={draft.summary}
              onChange={(summary) => update({ summary })}
              maxLength={isMemory ? MEMORY_DESCRIPTION_MAX : DECISION_WHY_MAX}
              placeholder={isMemory ? undefined : "Optional"}
            />
            <Field
              styles={styles}
              theme={theme}
              label={isMemory ? "Body" : "Details"}
              value={draft.body}
              onChange={(body) => update({ body })}
              maxLength={isMemory ? MEMORY_BODY_MAX : DECISION_DETAILS_MAX}
              tall
              placeholder={isMemory ? undefined : "Optional"}
            />
            <View style={styles.actions}>
              <RowButton
                styles={styles}
                theme={theme}
                icon="Check"
                label="Save"
                accessibilityLabel={`Save ${data.entryId}`}
                disabled={!draft.title.trim() || (isMemory && !draft.summary.trim()) || busy}
                onPress={() => void save()}
              />
              <RowButton
                styles={styles}
                theme={theme}
                icon="X"
                label="Cancel"
                accessibilityLabel={`Cancel editing ${data.entryId}`}
                onPress={() => setDraft(null)}
              />
            </View>
          </View>
        ) : (
          <>
            <Text style={[styles.text, undone ? styles.struck : null]} selectable>
              {shownTitle}
            </Text>
            {shownSummary ? <Text style={[styles.muted, undone ? styles.struck : null]}>{shownSummary}</Text> : null}
            {notice ? <Text style={styles.muted}>{notice}</Text> : null}
            {undone ? (
              <Text style={styles.muted}>Undone</Text>
            ) : (
              <View style={styles.actions}>
                {data.undoSaved === false || localEdit?.undoSaved === false ? (
                  <Text style={styles.muted}>Undo isn't available</Text>
                ) : data.action !== "undo" ? (
                  <RowButton
                    styles={styles}
                    theme={theme}
                    icon="Undo2"
                    label="Undo"
                    accessibilityLabel={`Undo change to ${data.entryId}`}
                    disabled={busy}
                    onPress={() => void runUndo()}
                  />
                ) : null}
                {canEdit ? (
                  <RowButton
                    styles={styles}
                    theme={theme}
                    icon="Pencil"
                    label="Edit"
                    accessibilityLabel={`Edit ${data.entryId}`}
                    disabled={busy}
                    onPress={() => void startEdit()}
                  />
                ) : null}
                {rowCanShare(data) ? (
                  <RowButton
                    styles={styles}
                    theme={theme}
                    icon="Share2"
                    label="Share with group"
                    accessibilityLabel={`Share ${data.entryId} with the group`}
                    disabled={busy}
                    onPress={() => void startShare()}
                  />
                ) : null}
              </View>
            )}
          </>
        )}
      </View>
      <GroupBoundary fallback={() => <Text style={styles.muted}>Could not show the dialog.</Text>}>
        <EntryDialogs
          workspaceId={data.workspaceId}
          projectKey={seenKey}
          theme={theme}
          compact={layout.compact}
          dialogs={dialogs}
          onChanged={() => undefined}
        />
      </GroupBoundary>
    </View>
  );
}
