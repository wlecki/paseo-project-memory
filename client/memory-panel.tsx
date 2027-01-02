import { type PluginWorkspacePanelProps, useRpc, useSubscription, useWorkspace } from "@getpaseo/plugin/client";
import { Icon, Loading, Markdown, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  DECISION_DETAILS_MAX,
  DECISION_TITLE_MAX,
  DECISION_WHY_MAX,
  MEMORY_BODY_MAX,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
  OLD_NOTE_DAYS,
  type DecisionEntry,
  type MemoryChange,
  type MemoryEntry,
  type MemorySnapshot,
  type MemoryType,
  deleteEntryRpc,
  getMemoryRpc,
  openFolderRpc,
  stillTrueRpc,
  undoChangeRpc,
  updateDecisionRpc,
  updateMemoryRpc,
  watchMemorySubscription,
} from "../shared/memory";
import type { GroupEntry } from "../shared/groups";
import { EntryDialogs, useEntryDialogs } from "./entry-dialog";
import { MEMORY_TYPES, changeLabel, compactionText, errorMessage, formatAge, formatKb, formatStatusAge, formatWhen, oneLine } from "./format";
import { canShareEntry } from "./group-format";
import { GroupSection, useWorkspaceGroup } from "./group-section";
import { Expandable, GroupBoundary, SectionTitle, SmallButton, showChangeToast } from "./panel-ui";
import { Preview, usePreview } from "./preview";
import { memoryQueryKey, previewBudget, refreshMemory, type SavedEntry, shownPreview } from "./query";
import { projectHint, shownMemory, unavailableReason, unavailableText } from "./unavailable";

type Theme = PluginWorkspacePanelProps["theme"];

const TABS = [
  { id: "entries", label: "Entries" },
  { id: "preview", label: "What agents see" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const RECENT_LIMIT = 10;
const WARN_RATIO = 0.9;

function useStyles(theme: Theme, compact: boolean) {
  return useMemo(() => {
    const pad = compact ? 12 : 16;
    return {
      pad,
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      header: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingHorizontal: pad,
        paddingVertical: 10,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      headerBody: { flex: 1, gap: 2 },
      headerTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      iconButton: { padding: compact ? 10 : 6, borderRadius: 6 },
      tabs: {
        flexDirection: "row" as const,
        gap: 16,
        paddingHorizontal: pad,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      tab: { paddingVertical: compact ? 10 : 6, borderBottomWidth: 2, borderBottomColor: "transparent" },
      tabOn: { borderBottomColor: theme.colors.accent },
      tabText: { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" as const },
      tabTextOn: { color: theme.colors.foreground },
      pane: { flex: 1 },
      paneHidden: { display: "none" as const },
      notice: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17, paddingHorizontal: pad, paddingTop: 8 },
      content: { paddingBottom: pad },
      sectionTitle: {
        color: theme.colors.foregroundMuted,
        fontSize: 11,
        fontWeight: "600" as const,
        textTransform: "uppercase" as const,
        letterSpacing: 0.5,
        paddingHorizontal: pad,
        paddingTop: 14,
        paddingBottom: 4,
      },
      review: {
        marginHorizontal: pad,
        marginTop: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        paddingVertical: 4,
      },
      reviewTitle: {
        color: theme.colors.foreground,
        fontSize: 13,
        fontWeight: "600" as const,
        paddingHorizontal: compact ? 10 : 12,
        paddingTop: 8,
      },
      reviewItem: { paddingHorizontal: compact ? 10 : 12, paddingVertical: 8, gap: 2 },
      warning: { color: theme.colors.statusWarning, fontSize: 12, lineHeight: 17 },
      danger: { color: theme.colors.statusDanger, fontSize: 12, lineHeight: 17 },
      entry: { paddingHorizontal: pad, paddingVertical: 8, gap: 2 },
      entryHead: { flexDirection: "row" as const, alignItems: "flex-start" as const, gap: 6 },
      entryHeadBody: { flex: 1, gap: 2 },
      chevron: { paddingTop: 2 },
      entryTitle: { color: theme.colors.foreground, fontSize: 13, lineHeight: 18, fontWeight: "500" as const },
      entryTitleMuted: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 },
      entryText: { color: theme.colors.foreground, fontSize: 13, lineHeight: 18 },
      entryId: { color: theme.colors.foregroundMuted, fontSize: 12, fontFamily: "monospace" },
      meta: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      expanded: { paddingLeft: 20, paddingTop: 4, gap: 6 },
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
        backgroundColor: theme.colors.surface1,
      },
      buttonText: { color: theme.colors.foreground, fontSize: 12 },
      dangerText: { color: theme.colors.statusDanger, fontSize: 12 },
      form: { paddingHorizontal: pad, paddingVertical: 8, gap: 6 },
      label: { color: theme.colors.foregroundMuted, fontSize: 12 },
      input: {
        color: theme.colors.foreground,
        fontSize: 13,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 6,
        paddingHorizontal: 8,
        paddingVertical: compact ? 8 : 6,
        backgroundColor: theme.colors.surface1,
      },
      bodyInput: { minHeight: 96, textAlignVertical: "top" as const },
      segments: { flexDirection: "row" as const, gap: 6 },
      segment: {
        paddingHorizontal: compact ? 12 : 10,
        paddingVertical: compact ? 7 : 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      segmentOn: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
      segmentText: { color: theme.colors.foreground, fontSize: 12 },
      segmentTextOn: { color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" as const },
      toggle: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 4,
        paddingHorizontal: pad,
        paddingVertical: compact ? 10 : 8,
      },
      recent: { marginTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.border },
      change: {
        flexDirection: "row" as const,
        alignItems: "flex-start" as const,
        gap: 8,
        paddingHorizontal: pad,
        paddingVertical: 6,
      },
      changeBody: { flex: 1, gap: 1 },
      struck: { textDecorationLine: "line-through" as const, color: theme.colors.foregroundMuted },
      empty: { padding: pad, gap: 8 },
      emptyTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      body: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 },
      error: { color: theme.colors.statusDanger, fontSize: 13, padding: pad },
    };
  }, [theme, compact]);
}

export type Styles = ReturnType<typeof useStyles>;

interface Shared {
  workspaceId: string;
  /**
   * The key of the project whose notes are drawn. It goes along with every change, so the server
   * can refuse one that was meant for the project the workspace had before.
   */
  projectKey: string | undefined;
  styles: Styles;
  theme: Theme;
  /** Opens the share dialog. Null when the project isn't in a group. */
  onShare: ((item: GroupEntry) => void) | null;
}

/** "Share with group", for the entries that can be shared. */
function ShareButton({ styles, theme, onShare, item }: Pick<Shared, "styles" | "theme" | "onShare"> & { item: GroupEntry }) {
  if (!onShare || !canShareEntry(item)) return null;
  return (
    <SmallButton
      styles={styles}
      theme={theme}
      icon="Share2"
      label="Share with group"
      accessibilityLabel={`Share ${item.entry.id} with the group`}
      onPress={() => onShare(item)}
    />
  );
}

function Field({
  styles,
  theme,
  label,
  value,
  onChange,
  maxLength,
  multiline,
  tall,
  placeholder,
}: {
  styles: Styles;
  theme: Theme;
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  multiline?: boolean;
  tall?: boolean;
  placeholder?: string;
}) {
  return (
    <View style={{ gap: 2 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        maxLength={maxLength}
        multiline={multiline}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={[styles.input, tall ? styles.bodyInput : null]}
      />
    </View>
  );
}

function TypeSelector({
  styles,
  value,
  onChange,
}: {
  styles: Styles;
  value: MemoryType;
  onChange: (value: MemoryType) => void;
}) {
  return (
    <View style={{ gap: 2 }}>
      <Text style={styles.label}>Type</Text>
      <View style={styles.segments} accessibilityRole="radiogroup">
        {MEMORY_TYPES.map((option) => {
          const on = option.value === value;
          return (
            <Pressable
              key={option.value}
              hitSlop={4}
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{ checked: on }}
              onPress={() => onChange(option.value)}
              style={[styles.segment, on ? styles.segmentOn : null]}
            >
              <Text style={on ? styles.segmentTextOn : styles.segmentText}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function useRefresh(workspaceId: string, projectKey?: string) {
  const queryClient = useQueryClient();
  return (saved?: SavedEntry) => refreshMemory(queryClient, workspaceId, saved, projectKey);
}


function useDelete(workspaceId: string, projectKey: string | undefined, kind: "memory" | "decision", id: string) {
  const toast = useToast();
  const refresh = useRefresh(workspaceId);
  const remove = useRpc(deleteEntryRpc);
  return useMutation({
    mutationFn: () => remove({ workspaceId, projectKey, kind, id }),
    onSuccess: async ({ undoSaved }) => {
      await refresh();
      showChangeToast(toast, undoSaved, `Deleted ${id}. Undo it under Recent changes.`);
    },
    onError: (error) => toast.error(errorMessage(error, "Could not delete.")),
  });
}

/** Status: unconfirmed or stale. Context and gotcha: old (more than OLD_NOTE_DAYS). */
type Review = "unconfirmed" | "stale" | "old" | null;

function reviewAge(entry: MemoryEntry, review: Review, now: number): string {
  if (review === "old") return formatAge(entry.updated, now);
  return entry.type === "status" ? formatStatusAge(entry.updated, review, now) : "";
}

function MemoryRow({ workspaceId, projectKey, styles, theme, onShare, entry, review, now }: Shared & { entry: MemoryEntry; review: Review; now: number }) {
  const toast = useToast();
  const refresh = useRefresh(workspaceId);
  const update = useRpc(updateMemoryRpc);
  const deleteMutation = useDelete(workspaceId, projectKey, "memory", entry.id);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(entry.title);
  const [description, setDescription] = useState(entry.description);
  const [type, setType] = useState<MemoryType>(entry.type);
  const [body, setBody] = useState(entry.body);

  const saveMutation = useMutation({
    mutationFn: () =>
      update({ workspaceId, projectKey, id: entry.id, title: oneLine(title), description: oneLine(description), type, body: body.trim() }),
    onSuccess: async ({ undoSaved }) => {
      setEditing(false);
      await refresh();
      showChangeToast(toast, undoSaved, `Saved ${entry.id}`);
    },
    onError: (error) => toast.error(errorMessage(error, "Could not save.")),
  });

  function startEdit() {
    setTitle(entry.title);
    setDescription(entry.description);
    setType(entry.type);
    setBody(entry.body);
    setEditing(true);
  }

  if (editing) {
    return (
      <View style={styles.form}>
        <Text style={styles.entryId}>{entry.id}</Text>
        <Field styles={styles} theme={theme} label="Title" value={title} onChange={setTitle} maxLength={MEMORY_TITLE_MAX} />
        <Field
          styles={styles}
          theme={theme}
          label="Description"
          value={description}
          onChange={setDescription}
          maxLength={MEMORY_DESCRIPTION_MAX}
          multiline
        />
        <TypeSelector styles={styles} value={type} onChange={setType} />
        <Field
          styles={styles}
          theme={theme}
          label="Body"
          value={body}
          onChange={setBody}
          maxLength={MEMORY_BODY_MAX}
          multiline
          tall
        />
        <View style={styles.actions}>
          <SmallButton
            styles={styles}
            theme={theme}
            icon="Check"
            label="Save"
            accessibilityLabel={`Save ${entry.id}`}
            disabled={!title.trim() || !description.trim() || saveMutation.isPending}
            onPress={() => saveMutation.mutate()}
          />
          <SmallButton
            styles={styles}
            theme={theme}
            icon="X"
            label="Cancel"
            accessibilityLabel={`Cancel editing ${entry.id}`}
            onPress={() => setEditing(false)}
          />
        </View>
      </View>
    );
  }

  const age = reviewAge(entry, review, now);
  const meta = [entry.id, entry.by].filter(Boolean).join(" · ");

  return (
    <Expandable
      styles={styles}
      theme={theme}
      open={open}
      onToggle={() => setOpen((v) => !v)}
      label={`${open ? "Close" : "Open"} memory ${entry.title}`}
      head={
        <>
          <Text style={styles.entryTitle}>{entry.title}</Text>
          {entry.description ? <Text style={styles.meta}>{entry.description}</Text> : null}
          {age ? <Text style={review ? styles.warning : styles.meta}>{age}</Text> : null}
        </>
      }
    >
      {entry.body.trim() ? <Markdown>{entry.body}</Markdown> : <Text style={styles.meta}>No body.</Text>}
      <Text style={styles.meta} selectable>
        {meta}
      </Text>
      <View style={styles.actions}>
        <SmallButton
          styles={styles}
          theme={theme}
          icon="Pencil"
          label="Edit"
          accessibilityLabel={`Edit ${entry.id}`}
          onPress={startEdit}
        />
        <SmallButton
          styles={styles}
          theme={theme}
          icon="Trash2"
          label="Delete"
          accessibilityLabel={`Delete ${entry.id}`}
          danger
          disabled={deleteMutation.isPending}
          onPress={() => deleteMutation.mutate()}
        />
        <ShareButton styles={styles} theme={theme} onShare={onShare} item={{ kind: "memory", entry }} />
      </View>
    </Expandable>
  );
}

function DecisionRow({ workspaceId, projectKey, styles, theme, onShare, entry }: Shared & { entry: DecisionEntry }) {
  const toast = useToast();
  const refresh = useRefresh(workspaceId);
  const update = useRpc(updateDecisionRpc);
  const deleteMutation = useDelete(workspaceId, projectKey, "decision", entry.id);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(entry.title);
  const [why, setWhy] = useState(entry.why ?? "");
  const [details, setDetails] = useState(entry.details ?? "");

  const saveMutation = useMutation({
    mutationFn: () =>
      update({
        workspaceId,
        projectKey,
        id: entry.id,
        title: oneLine(title),
        why: oneLine(why) || null,
        details: details.trim() || null,
      }),
    onSuccess: async ({ undoSaved }) => {
      setEditing(false);
      await refresh();
      showChangeToast(toast, undoSaved, `Saved ${entry.id}`);
    },
    onError: (error) => toast.error(errorMessage(error, "Could not save.")),
  });

  function startEdit() {
    setTitle(entry.title);
    setWhy(entry.why ?? "");
    setDetails(entry.details ?? "");
    setEditing(true);
  }

  if (editing) {
    return (
      <View style={styles.form}>
        <Text style={styles.entryId}>{entry.id}</Text>
        <Field
          styles={styles}
          theme={theme}
          label="Title"
          value={title}
          onChange={setTitle}
          maxLength={DECISION_TITLE_MAX}
          multiline
        />
        <Field
          styles={styles}
          theme={theme}
          label="Why"
          value={why}
          onChange={setWhy}
          maxLength={DECISION_WHY_MAX}
          multiline
          placeholder="Optional"
        />
        <Field
          styles={styles}
          theme={theme}
          label="Details"
          value={details}
          onChange={setDetails}
          maxLength={DECISION_DETAILS_MAX}
          multiline
          tall
          placeholder="Optional"
        />
        <View style={styles.actions}>
          <SmallButton
            styles={styles}
            theme={theme}
            icon="Check"
            label="Save"
            accessibilityLabel={`Save ${entry.id}`}
            disabled={!title.trim() || saveMutation.isPending}
            onPress={() => saveMutation.mutate()}
          />
          <SmallButton
            styles={styles}
            theme={theme}
            icon="X"
            label="Cancel"
            accessibilityLabel={`Cancel editing ${entry.id}`}
            onPress={() => setEditing(false)}
          />
        </View>
      </View>
    );
  }

  const superseded = !!entry.supersededBy;
  const meta = [
    entry.id,
    entry.date || null,
    entry.by,
    entry.supersedes.length > 0 ? `supersedes ${entry.supersedes.join(", ")}` : null,
    entry.supersededBy ? `superseded by ${entry.supersededBy}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Expandable
      styles={styles}
      theme={theme}
      open={open}
      onToggle={() => setOpen((v) => !v)}
      label={`${open ? "Close" : "Open"} decision ${entry.id}`}
      head={
        <>
          <Text style={superseded ? styles.entryTitleMuted : styles.entryTitle}>{entry.title}</Text>
          {entry.why ? <Text style={styles.meta}>{entry.why}</Text> : null}
          <Text style={styles.meta}>{meta}</Text>
        </>
      }
    >
      {entry.details?.trim() ? <Markdown>{entry.details}</Markdown> : <Text style={styles.meta}>No details.</Text>}
      <View style={styles.actions}>
        <SmallButton
          styles={styles}
          theme={theme}
          icon="Pencil"
          label="Edit"
          accessibilityLabel={`Edit ${entry.id}`}
          onPress={startEdit}
        />
        <SmallButton
          styles={styles}
          theme={theme}
          icon="Trash2"
          label="Delete"
          accessibilityLabel={`Delete ${entry.id}`}
          danger
          disabled={deleteMutation.isPending}
          onPress={() => deleteMutation.mutate()}
        />
        <ShareButton styles={styles} theme={theme} onShare={onShare} item={{ kind: "decision", entry }} />
      </View>
    </Expandable>
  );
}

function StaleItem({ workspaceId, projectKey, styles, theme, entry, review, now }: Shared & { entry: MemoryEntry; review: Review; now: number }) {
  const toast = useToast();
  const refresh = useRefresh(workspaceId);
  const stillTrue = useRpc(stillTrueRpc);
  const deleteMutation = useDelete(workspaceId, projectKey, "memory", entry.id);
  const stillTrueMutation = useMutation({
    mutationFn: () => stillTrue({ workspaceId, projectKey, id: entry.id }),
    onSuccess: async ({ undoSaved }) => {
      await refresh();
      showChangeToast(toast, undoSaved, `Marked ${entry.id} still true`);
    },
    onError: (error) => toast.error(errorMessage(error, "Could not update.")),
  });
  const age = reviewAge(entry, review, now);

  return (
    <View style={styles.reviewItem}>
      <Text style={styles.entryTitle}>{entry.title}</Text>
      <Text style={styles.meta}>{[entry.id, age].filter(Boolean).join(" · ")}</Text>
      <View style={styles.actions}>
        <SmallButton
          styles={styles}
          theme={theme}
          icon="Check"
          label="Still true"
          accessibilityLabel={`Mark ${entry.id} still true`}
          disabled={stillTrueMutation.isPending}
          onPress={() => stillTrueMutation.mutate()}
        />
        <SmallButton
          styles={styles}
          theme={theme}
          icon="Trash2"
          label="Delete"
          accessibilityLabel={`Delete ${entry.id}`}
          danger
          disabled={deleteMutation.isPending}
          onPress={() => deleteMutation.mutate()}
        />
      </View>
    </View>
  );
}

function ChangeLine({
  workspaceId,
  projectKey,
  styles,
  theme,
  change,
  memoryType,
  now,
}: Shared & { change: MemoryChange; memoryType: MemoryType | null; now: number }) {
  const toast = useToast();
  const refresh = useRefresh(workspaceId);
  const undo = useRpc(undoChangeRpc);

  const undoMutation = useMutation({
    mutationFn: () => undo({ workspaceId, projectKey, changeId: change.id }),
    onSuccess: async (result) => {
      await refresh();
      toast.show(result.message, { variant: result.undone && result.undoSaved !== false ? "success" : "warning" });
    },
    onError: (error) => toast.error(errorMessage(error, "Could not undo.")),
  });

  const canUndo = !change.undone && change.action !== "undo";
  const who = change.agentTitle ?? "user";

  return (
    <View style={styles.change}>
      <View style={styles.changeBody}>
        <Text style={[styles.entryText, change.undone ? styles.struck : null]} numberOfLines={1}>
          {changeLabel(change.action, change.kind, change.entryId, memoryType)}
          {change.undone ? " (undone)" : ""}
        </Text>
        {change.title ? (
          <Text style={styles.meta} numberOfLines={1}>
            {change.title}
          </Text>
        ) : null}
        <Text style={styles.meta} numberOfLines={1}>
          {who} · {formatWhen(change.at, now)}
        </Text>
      </View>
      {canUndo ? (
        <SmallButton
          styles={styles}
          theme={theme}
          icon="Undo2"
          label="Undo"
          accessibilityLabel={`Undo change to ${change.entryId}`}
          disabled={undoMutation.isPending}
          onPress={() => undoMutation.mutate()}
        />
      ) : null}
    </View>
  );
}

/**
 * The panel of one workspace. The key gives every workspace its own instance, so nothing of the
 * workspace shown before (notes, an open dialog, an unsaved edit) is left when the host reuses the panel.
 */
export function MemoryPanel(props: PluginWorkspacePanelProps) {
  return <WorkspaceMemory key={props.workspaceId} {...props} />;
}

/** Loads the workspace's memory, and shows why there is none for a workspace without a project. */
function WorkspaceMemory({ theme, layout, workspaceId }: PluginWorkspacePanelProps) {
  const styles = useStyles(theme, layout.compact);
  const getMemory = useRpc(getMemoryRpc);
  const [tab, setTab] = useState<Tab>("entries");
  const hint = useWorkspace(workspaceId, projectHint);
  const memoryQuery = useQuery({
    queryKey: memoryQueryKey(workspaceId),
    queryFn: () => getMemory({ workspaceId }),
    // The app already knows that there is no project to ask about.
    enabled: hint !== "none",
    refetchInterval: (query) => (shownMemory(hint, query.state.data)?.split ? 15_000 : false),
  });
  const reason = unavailableReason(hint, memoryQuery.data);
  if (reason) {
    const { title, body, retry } = unavailableText(reason, hint);
    return (
      <View style={styles.screen}>
        <View style={styles.header}>
          <View style={styles.headerBody}>
            <Text style={styles.headerTitle} numberOfLines={1} accessibilityRole="header">
              Memory
            </Text>
          </View>
        </View>
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{title}</Text>
            <Text style={styles.body}>{body}</Text>
            {/* A failed check keeps the last answer, so say that it's old. */}
            {retry && memoryQuery.isError && !memoryQuery.isFetching ? (
              <Text style={styles.error}>
                {`The last check failed, so this may be out of date. ${errorMessage(memoryQuery.error, "")}`.trim()}
              </Text>
            ) : null}
            {retry ? (
              <View style={styles.actions}>
                <SmallButton
                  styles={styles}
                  theme={theme}
                  icon="RefreshCw"
                  label="Check again"
                  accessibilityLabel="Check again for this workspace's memory"
                  disabled={memoryQuery.isFetching}
                  onPress={() => void memoryQuery.refetch()}
                />
              </View>
            ) : null}
          </View>
        </ScrollView>
      </View>
    );
  }
  const data = shownMemory(hint, memoryQuery.data);
  return (
    <MemoryBody
      // A new instance when the workspace's project becomes another one (a changed git remote), so
      // no draft or open dialog of the project shown before can be saved into this one.
      key={data?.project.key ?? ""}
      tab={tab}
      setTab={setTab}
      theme={theme}
      layout={layout}
      workspaceId={workspaceId}
      styles={styles}
      data={data}
      loadError={memoryQuery.isError ? { error: memoryQuery.error } : null}
    />
  );
}

interface BodyProps extends Pick<PluginWorkspacePanelProps, "theme" | "layout" | "workspaceId"> {
  styles: Styles;
  tab: Tab;
  setTab: (tab: Tab) => void;
  data: MemorySnapshot | undefined;
  /** Set when the last load failed. The list of an earlier load stays under it. */
  loadError: { error: unknown } | null;
}

function MemoryBody({ tab, setTab, theme, layout, workspaceId, styles, data, loadError }: BodyProps) {
  const toast = useToast();
  const refresh = useRefresh(workspaceId, data?.project.key);
  const openFolder = useRpc(openFolderRpc);
  const [showSuperseded, setShowSuperseded] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useSubscription(watchMemorySubscription, { workspaceId }, () => {
    void refresh();
  });

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // The daemon opens the folder on its own machine, so show the path too.
  const openMutation = useMutation({
    mutationFn: (old: boolean) => openFolder({ workspaceId, old }),
    onSuccess: (result) => toast.show(`Opened ${result.path}`, { variant: "info" }),
    onError: (error) => toast.error(errorMessage(error, "Could not open the memory folder.")),
  });

  const groupQuery = useWorkspaceGroup(workspaceId, data?.project.key);
  const preview = usePreview(workspaceId, data?.project.key, tab === "preview");
  const dialogs = useEntryDialogs();

  const group = groupQuery.isSuccess ? groupQuery.data : undefined;
  const membership = group?.status === "member" && group.notes.status === "ready" ? group.group : null;
  const shared: Shared = {
    workspaceId,
    projectKey: data?.project.key,
    styles,
    theme,
    onShare: membership && ((item) => dialogs.open({ mode: "share", group: membership, item })),
  };

  const groups = useMemo(() => {
    const memories = data?.memories ?? [];
    const stale = new Set(data?.staleStatus ?? []);
    const unconfirmed = new Set(data?.unconfirmedStatus ?? []);
    const old = new Set(data?.oldNotes ?? []);
    const review = (id: string): Review =>
      unconfirmed.has(id) ? "unconfirmed" : stale.has(id) ? "stale" : old.has(id) ? "old" : null;
    const byNewest = (a: MemoryEntry, b: MemoryEntry) => b.updated.localeCompare(a.updated);
    const status = memories.filter((m) => m.type === "status");
    return {
      review,
      staleEntries: status.filter((m) => stale.has(m.id)),
      oldEntries: memories.filter((m) => m.type !== "status" && old.has(m.id)),
      status: [
        ...status.filter((m) => !stale.has(m.id)).sort(byNewest),
        ...status.filter((m) => stale.has(m.id)).sort(byNewest),
      ],
      context: memories.filter((m) => m.type === "context"),
      gotcha: memories.filter((m) => m.type === "gotcha"),
      types: new Map(memories.map((m) => [m.id, m.type] as const)),
    };
  }, [data]);

  const decisions = data?.decisions ?? [];
  const activeDecisions = decisions.filter((d) => !d.supersededBy);
  const supersededDecisions = decisions.filter((d) => d.supersededBy);
  const recent = (data?.recent ?? []).slice(0, RECENT_LIMIT);

  const projectOnly = data?.hookEnabled && (!group || groupQuery.isFetching || (group.status === "member" && !group.budget));
  const joined = !projectOnly && group?.status === "member" ? group.budget : undefined;
  const budget = tab === "preview" ? previewBudget(shownPreview(preview)) : data?.budget;
  const prompt = tab === "preview" ? budget : joined ?? budget;
  const stored = budget?.storedBytes ?? 0;
  const limit = budget?.storageLimitBytes ?? 1;
  const full = stored >= limit;
  const nearFull = stored > limit * WARN_RATIO;
  const meterColor = full ? theme.colors.statusDanger : nearFull ? theme.colors.statusWarning : theme.colors.foregroundMuted;
  const needsReview = groups.staleEntries.length > 0 || groups.oldEntries.length > 0 || nearFull;
  const isEmpty = (data?.memories.length ?? 0) === 0 && decisions.length === 0;

  const memorySection = (title: string, entries: MemoryEntry[]) =>
    entries.length > 0 ? (
      <>
        <SectionTitle styles={styles}>{title}</SectionTitle>
        {entries.map((entry) => (
          <MemoryRow key={entry.id} {...shared} entry={entry} review={groups.review(entry.id)} now={now} />
        ))}
      </>
    ) : null;

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.headerBody}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {data?.project.name ?? "Memory"}
          </Text>
          {budget && prompt ? (
            <>
              <Text style={styles.meta}>
                {tab === "entries" && projectOnly ? "Project only" : "Always loaded"} {formatKb(prompt.usedBytes)} / {formatKb(prompt.limitBytes)} KB
              </Text>
              <Text style={[styles.meta, { color: meterColor }]}>
                Stored {formatKb(stored)} / {formatKb(limit)} KB
              </Text>
            </>
          ) : null}
        </View>
        <Pressable
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Refresh memory"
          onPress={() => void refresh()}
          style={styles.iconButton}
        >
          <Icon name="RefreshCw" size={16} color={theme.colors.foregroundMuted} />
        </Pressable>
        <Pressable
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Open the memory folder"
          disabled={openMutation.isPending}
          onPress={() => openMutation.mutate(false)}
          style={styles.iconButton}
        >
          <Icon name="FolderOpen" size={16} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      <View style={styles.tabs} accessibilityRole="tablist">
        {TABS.map(({ id, label }) => {
          const on = id === tab;
          return (
            <Pressable
              key={id}
              hitSlop={4}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: on }}
              aria-selected={on}
              onPress={() => setTab(id)}
              style={[styles.tab, on ? styles.tabOn : null]}
            >
              <Text style={[styles.tabText, on ? styles.tabTextOn : null]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
      {/* Hidden, not removed, so switching tabs keeps an unsaved edit. */}
      <View style={tab === "entries" ? styles.pane : styles.paneHidden}>
        {loadError ? <Text style={styles.error}>{errorMessage(loadError.error, "Could not load memory.")}</Text> : null}
        {/* A failed refresh keeps the list, and any unsaved edit in it. */}
        {!data ? (
          loadError ? null : <Loading />
        ) : (
          <ScrollView contentContainerStyle={styles.content}>
            {data.split ? (
              <View>
                <Text style={styles.notice}>
                  {data.split.count === 1
                    ? "This project has 1 older note from before it got a git remote. Agents don't see it: "
                    : `This project has ${data.split.count} older notes from before it got a git remote. Agents don't see them: `}
                  {data.split.folder}
                </Text>
                <View style={[styles.actions, { paddingHorizontal: styles.pad }]}>
                  <SmallButton
                    styles={styles}
                    theme={theme}
                    icon="FolderOpen"
                    label="Open old folder"
                    accessibilityLabel="Open old folder"
                    disabled={openMutation.isPending}
                    onPress={() => openMutation.mutate(true)}
                  />
                </View>
              </View>
            ) : null}
            {!data.hookEnabled ? (
              <Text style={styles.notice}>
                This workspace is left out in rollout.json, so its agents don't get any memory. You can still edit it here.
              </Text>
            ) : null}
            {prompt && (prompt.shortened || prompt.omitted) ? (
              <Text style={styles.notice}>{compactionText(prompt)}</Text>
            ) : null}
            {needsReview ? (
              <View style={styles.review}>
                <Text style={styles.reviewTitle} accessibilityRole="header">
                  Review
                </Text>
                {nearFull ? (
                  <View style={styles.reviewItem}>
                    <Text style={full ? styles.danger : styles.warning}>
                      {full
                        ? "Project storage is full. Edits that keep or reduce the stored size can still be saved."
                        : `Only ${limit - stored} bytes of project storage remain. Larger changes won't fit.`}
                    </Text>
                  </View>
                ) : null}
                {groups.staleEntries.length > 0 ? (
                  <Text style={[styles.meta, { paddingHorizontal: layout.compact ? 10 : 12, paddingTop: 4 }]}>
                    These status notes haven't changed in a while. Are they still true?
                  </Text>
                ) : null}
                {groups.staleEntries.map((entry) => (
                  <StaleItem key={entry.id} {...shared} entry={entry} review={groups.review(entry.id)} now={now} />
                ))}
                {groups.oldEntries.length > 0 ? (
                  <Text style={[styles.meta, { paddingHorizontal: layout.compact ? 10 : 12, paddingTop: 4 }]}>
                    These notes haven't changed in over {OLD_NOTE_DAYS} days. Are they still true?
                  </Text>
                ) : null}
                {groups.oldEntries.map((entry) => (
                  <StaleItem key={entry.id} {...shared} entry={entry} review="old" now={now} />
                ))}
              </View>
            ) : null}
            {isEmpty ? (
              <View style={styles.empty}>
                <Text style={styles.emptyTitle}>Nothing saved yet</Text>
                <Text style={styles.body}>
                  Agents add decisions and memories here as you work, and every agent in this project gets them.
                  Rules belong in the project's AGENTS.md.
                </Text>
              </View>
            ) : (
              <>
                {memorySection("Status", groups.status)}
                {memorySection("Context", groups.context)}
                {memorySection("Gotchas", groups.gotcha)}
                {decisions.length > 0 ? <SectionTitle styles={styles}>Decisions</SectionTitle> : null}
                {decisions.length > 0 && activeDecisions.length === 0 ? (
                  <Text style={styles.notice}>No active decisions.</Text>
                ) : null}
                {activeDecisions.map((entry) => (
                  <DecisionRow key={entry.id} {...shared} entry={entry} />
                ))}
                {supersededDecisions.length > 0 ? (
                  <>
                    <Pressable
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={showSuperseded ? "Hide superseded decisions" : "Show superseded decisions"}
                      accessibilityState={{ expanded: showSuperseded }}
                      onPress={() => setShowSuperseded((v) => !v)}
                      style={styles.toggle}
                    >
                      <Icon
                        name={showSuperseded ? "ChevronDown" : "ChevronRight"}
                        size={14}
                        color={theme.colors.foregroundMuted}
                      />
                      <Text style={styles.meta}>Superseded ({supersededDecisions.length})</Text>
                    </Pressable>
                    {showSuperseded
                      ? supersededDecisions.map((entry) => <DecisionRow key={entry.id} {...shared} entry={entry} />)
                      : null}
                  </>
                ) : null}
              </>
            )}
            {recent.length > 0 ? (
              <View style={styles.recent}>
                <SectionTitle styles={styles}>Recent changes</SectionTitle>
                {recent.map((change) => (
                  <ChangeLine
                    key={change.id}
                    {...shared}
                    change={change}
                    memoryType={change.kind === "memory" ? (groups.types.get(change.entryId) ?? null) : null}
                    now={now}
                  />
                ))}
              </View>
            ) : null}
            <GroupBoundary
              fallback={(retry) => (
                <View>
                  <Text style={styles.notice}>Could not show the group's notes.</Text>
                  <View style={[styles.actions, { paddingHorizontal: styles.pad }]}>
                    <SmallButton
                      styles={styles}
                      theme={theme}
                      icon="RefreshCw"
                      label="Try again"
                      accessibilityLabel="Try showing the group's notes again"
                      onPress={retry}
                    />
                  </View>
                </View>
              )}
            >
              <GroupSection
                workspaceId={workspaceId}
                projectKey={data.project.key}
                styles={styles}
                theme={theme}
                compact={layout.compact}
                now={now}
                query={groupQuery}
                openDialog={dialogs.open}
                onChanged={() => void refresh()}
              />
            </GroupBoundary>
          </ScrollView>
        )}
      </View>
      {tab === "preview" ? (
        <View style={styles.pane}>
          <Preview query={preview} theme={theme} styles={styles} onRetry={() => void refresh()} />
        </View>
      ) : null}
      <GroupBoundary fallback={() => <Text style={styles.notice}>Could not show the dialog.</Text>}>
        <EntryDialogs
          workspaceId={workspaceId}
          projectKey={data?.project.key}
          theme={theme}
          compact={layout.compact}
          dialogs={dialogs}
          onChanged={(saved) => void refresh(saved)}
        />
      </GroupBoundary>
    </View>
  );
}
