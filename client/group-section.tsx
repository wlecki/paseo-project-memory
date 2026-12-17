import { type PluginWorkspacePanelProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, Markdown, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { type UseQueryResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  deleteGroupEntryRpc,
  entryVersion,
  getWorkspaceGroupRpc,
  groupEntryRef,
  groupStillTrueRpc,
  undoGroupChangeRpc,
  type GroupAudience,
  type GroupEntry,
  type WorkspaceGroup,
} from "../shared/groups";
import type { MemoryChange } from "../shared/memory";
import {
  CurrentEntry,
  DialogButton,
  EraseSwitch,
  NotErased,
  Problem,
  useDialogStyles,
  type EntryTarget,
} from "./entry-dialog";
import { changeLabel, errorMessage, formatAge, formatWhen } from "./format";
import {
  afterDelete,
  entryMeta,
  fitText,
  leftText,
  listChangedText,
  noGroupText,
  noticeAfterLoad,
  projectLabels,
  seeText,
  startDelete,
  stopSeeingText,
  type ListNotice,
} from "./group-format";
import { openGroupsSettings } from "./host";
import type { Styles } from "./memory-panel";
import { Expandable, SectionTitle, SmallButton, showChangeToast, useBusy } from "./panel-ui";
import { groupQueryKey } from "./query";

type Theme = PluginWorkspacePanelProps["theme"];
type Member = Extract<WorkspaceGroup, { status: "member" }>;
type Notes = Extract<Member["notes"], { status: "ready" }>;

const RECENT_LIMIT = 10;

export function useWorkspaceGroup(workspaceId: string) {
  const getGroup = useRpc(getWorkspaceGroupRpc);
  return useQuery({ queryKey: groupQueryKey(workspaceId), queryFn: () => getGroup({ workspaceId }) });
}

interface Shared {
  workspaceId: string;
  styles: Styles;
  theme: Theme;
  onChanged: () => void;
}

function GroupEntryRow({
  workspaceId,
  styles,
  theme,
  onChanged,
  groupId,
  item,
  old,
  now,
  onEdit,
  onDelete,
}: Shared & { groupId: string; item: GroupEntry; old: boolean; now: number; onEdit: () => void; onDelete: () => void }) {
  const toast = useToast();
  const confirm = useRpc(groupStillTrueRpc);
  const [open, setOpen] = useState(false);
  const [busy, run] = useBusy();
  const { entry } = item;
  const ref = groupEntryRef(groupId, entry.id);
  const summary = item.kind === "memory" ? item.entry.description : item.entry.why;
  const more = (item.kind === "memory" ? item.entry.body : item.entry.details)?.trim();

  const stillTrue = () =>
    run(async () => {
      try {
        const result = await confirm({ workspaceId, groupId, id: entry.id });
        onChanged();
        if (result.status === "saved") showChangeToast(toast, result.undoSaved, `Marked ${ref} still true`);
        else toast.error(result.status === "left" ? leftText("changed") : result.message);
      } catch {
        toast.error("Could not update.");
      }
    });

  return (
    <Expandable
      styles={styles}
      theme={theme}
      open={open}
      onToggle={() => setOpen((v) => !v)}
      label={`${open ? "Close" : "Open"} ${item.kind === "memory" ? "shared note" : "shared decision"} ${entry.title}`}
      head={
        <>
          <Text style={styles.entryTitle}>{entry.title}</Text>
          {summary ? <Text style={styles.meta}>{summary}</Text> : null}
          <Text style={styles.meta}>{entryMeta(groupId, item)}</Text>
          {old && item.kind === "memory" ? <Text style={styles.warning}>{formatAge(item.entry.updated, now)}</Text> : null}
        </>
      }
    >
      {more ? <Markdown>{more}</Markdown> : <Text style={styles.meta}>{item.kind === "memory" ? "No body." : "No details."}</Text>}
      <View style={styles.actions}>
        {old ? (
          <SmallButton
            styles={styles}
            theme={theme}
            icon="Check"
            label="Still true"
            accessibilityLabel={`Mark ${ref} still true`}
            disabled={busy}
            onPress={stillTrue}
          />
        ) : null}
        <SmallButton styles={styles} theme={theme} icon="Pencil" label="Edit" accessibilityLabel={`Edit ${ref}`} onPress={onEdit} />
        <SmallButton
          styles={styles}
          theme={theme}
          icon="Trash2"
          label="Delete"
          accessibilityLabel={`Delete ${ref}`}
          danger
          onPress={onDelete}
        />
      </View>
    </Expandable>
  );
}

function GroupChangeLine({
  workspaceId,
  styles,
  theme,
  onChanged,
  groupId,
  fingerprint,
  change,
  type,
  now,
  onAudience,
}: Shared & {
  groupId: string;
  fingerprint: string;
  change: MemoryChange;
  type: "context" | "gotcha" | null;
  now: number;
  /** Null when an undo starts, the new list when it changed. */
  onAudience: (audience: GroupAudience | null) => void;
}) {
  const toast = useToast();
  const undoChange = useRpc(undoGroupChangeRpc);
  const [busy, run] = useBusy();
  const ref = groupEntryRef(groupId, change.entryId);

  const undo = () =>
    run(async () => {
      onAudience(null);
      try {
        const result = await undoChange({ workspaceId, groupId, changeId: change.id, fingerprint });
        if (result.status === "audience-changed") return onAudience(result.audience);
        onChanged();
        if (result.status === "undone") toast.show(result.message, { variant: result.undoSaved === false ? "warning" : "success" });
        else toast.show(result.status === "left" ? leftText("changed") : result.message, { variant: "warning" });
      } catch {
        toast.error("Could not undo.");
      }
    });

  return (
    <View style={styles.change}>
      <View style={styles.changeBody}>
        <Text style={[styles.entryText, change.undone ? styles.struck : null]} numberOfLines={1}>
          {changeLabel(change.action, change.kind, ref, type)}
          {change.undone ? " (undone)" : ""}
        </Text>
        {change.title ? (
          <Text style={styles.meta} numberOfLines={1}>
            {change.title}
          </Text>
        ) : null}
        <Text style={styles.meta} numberOfLines={1}>
          {formatWhen(change.at, now)}
        </Text>
      </View>
      {!change.undone && change.action !== "undo" ? (
        <SmallButton
          styles={styles}
          theme={theme}
          icon="Undo2"
          label="Undo"
          accessibilityLabel={`Undo change to ${ref}`}
          disabled={busy}
          onPress={undo}
        />
      ) : null}
    </View>
  );
}

interface Deleting {
  groupId: string;
  item: GroupEntry;
  audience: GroupAudience;
}

function DeleteDialog({
  workspaceId,
  theme,
  compact,
  onChanged,
  groupId,
  item,
  audience,
}: Omit<Shared, "styles"> & Deleting & { compact: boolean }) {
  const styles = useDialogStyles(theme, compact);
  const toast = useToast();
  const deleteEntry = useRpc(deleteGroupEntryRpc);
  const [open, setOpen] = useState(true);
  const [state, setState] = useState(() => startDelete(item, audience));
  const [busy, run] = useBusy();
  const isOpen = useRef(open);
  const ref = groupEntryRef(groupId, item.entry.id);

  const close = () => {
    isOpen.current = false;
    setOpen(false);
  };
  const fail = (problem: string) => {
    setState((last) => ({ ...last, problem }));
    if (!isOpen.current) toast.error(problem);
  };

  const remove = () =>
    run(async () => {
      setState((last) => ({ ...last, problem: null }));
      try {
        const { fingerprint } = state.audience;
        const version = entryVersion(state.item);
        const result = await deleteEntry({ workspaceId, groupId, id: item.entry.id, version, fingerprint, erase: state.erase });
        const next = afterDelete(state, ref, result);
        if (next.problem) {
          setState(next);
          if (result.status === "entry-changed") onChanged();
          return fail(next.problem);
        }
        onChanged();
        if (next.message) {
          toast.show(next.message.text, { variant: next.message.warning ? "warning" : "success" });
          return close();
        }
        setState(next);
        if (!isOpen.current) toast.error(`Deleted ${ref}, but old text may still be in ${next.notErased?.join(", ")}`);
      } catch {
        fail("Could not delete.");
      }
    });

  return (
    <Modal title={state.notErased ? `Deleted ${ref}` : `Delete ${ref}?`} open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <Modal.Content contentContainerStyle={styles.content}>
        {state.notErased ? (
          <>
            <NotErased styles={styles} paths={state.notErased} />
            <View style={styles.buttons}>
              <DialogButton styles={styles} look="main" label="Close" onPress={close} />
            </View>
          </>
        ) : (
          <>
            {entryVersion(state.item) === entryVersion(item) ? (
              <Text style={styles.strong}>{item.entry.title}</Text>
            ) : (
              <CurrentEntry styles={styles} groupId={groupId} item={state.item} />
            )}
            <Text style={styles.text}>{stopSeeingText(state.audience.projects)}</Text>
            {/* The first list is the one in the panel. Show it again only when it's another one. */}
            {state.audience.fingerprint !== audience.fingerprint ? (
              <Text style={styles.muted}>{projectLabels(state.audience.projects).join(", ")}</Text>
            ) : null}
            <EraseSwitch
              styles={styles}
              hint="Removes earlier versions from the history. You can't undo this delete."
              value={state.erase}
              disabled={busy}
              onChange={(erase) => setState((last) => ({ ...last, erase }))}
            />
            <Problem styles={styles}>{state.problem}</Problem>
            <View style={styles.buttons}>
              <DialogButton
                styles={styles}
                look="danger"
                label={busy ? "Deleting…" : "Delete"}
                disabled={busy}
                busy={busy}
                onPress={remove}
              />
              <DialogButton styles={styles} label="Cancel" onPress={close} />
            </View>
          </>
        )}
      </Modal.Content>
    </Modal>
  );
}

function ReadyNotes({
  member,
  notes,
  now,
  openDialog,
  onDelete,
  onAudience,
  ...shared
}: Shared & {
  member: Member;
  notes: Notes;
  now: number;
  openDialog: (target: EntryTarget) => void;
  onDelete: (deleting: Deleting) => void;
  onAudience: (audience: GroupAudience | null) => void;
}) {
  const { styles, theme } = shared;
  const { group, audience } = member;
  const items: GroupEntry[] = [
    ...notes.memories.map((entry) => ({ kind: "memory" as const, entry })),
    ...notes.decisions.map((entry) => ({ kind: "decision" as const, entry })),
  ];
  const old = new Set(notes.oldNotes);
  const fit = fitText(notes.fit);
  const recent = notes.recent.slice(0, RECENT_LIMIT);
  const typeOf = (id: string) => {
    const type = notes.memories.find((entry) => entry.id === id)?.type;
    return type === "context" || type === "gotcha" ? type : null;
  };

  return (
    <>
      {fit ? <Text style={styles.notice}>{fit}</Text> : null}
      {items.length === 0 ? (
        <Text style={styles.notice}>Nothing shared yet. Share a note from this project, or add one here.</Text>
      ) : null}
      {items.map((item) => (
        <GroupEntryRow
          key={`${group.id}/${item.entry.id}`}
          {...shared}
          groupId={group.id}
          item={item}
          old={item.kind === "memory" && old.has(item.entry.id)}
          now={now}
          onEdit={() => openDialog({ mode: "edit", group, item })}
          onDelete={() => onDelete({ groupId: group.id, item, audience })}
        />
      ))}
      <View style={[styles.actions, { paddingHorizontal: styles.pad, paddingTop: 4 }]}>
        <SmallButton
          styles={styles}
          theme={theme}
          icon="Plus"
          label="Add to group"
          accessibilityLabel={`Add to ${group.name}`}
          onPress={() => openDialog({ mode: "add", group })}
        />
      </View>
      {recent.length > 0 ? (
        <>
          <SectionTitle styles={styles}>Recent group changes</SectionTitle>
          {recent.map((change) => (
            <GroupChangeLine
              key={change.id}
              {...shared}
              groupId={group.id}
              fingerprint={audience.fingerprint}
              change={change}
              type={change.kind === "memory" ? typeOf(change.entryId) : null}
              now={now}
              onAudience={onAudience}
            />
          ))}
        </>
      ) : null}
    </>
  );
}

function LinkLine({ styles, text, link, onPress }: { styles: Styles; text: string; link: string; onPress: () => void }) {
  return (
    <View style={{ paddingBottom: 4 }}>
      <Text style={styles.notice}>{text}</Text>
      <Pressable
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={link}
        onPress={onPress}
        style={{ alignSelf: "flex-start", paddingHorizontal: styles.pad, paddingVertical: 6 }}
      >
        <Text style={[styles.buttonText, { textDecorationLine: "underline" }]}>{link}</Text>
      </Pressable>
    </View>
  );
}

function LoadFailed({ styles, theme, reason, query }: { styles: Styles; theme: Theme; reason: string; query: GroupQuery }) {
  return (
    <View>
      <Text style={[styles.notice, { color: theme.colors.statusDanger }]} selectable>
        Could not load the group's notes: {reason}
      </Text>
      <View style={[styles.actions, { paddingHorizontal: styles.pad }]}>
        <SmallButton
          styles={styles}
          theme={theme}
          icon="RefreshCw"
          label="Try again"
          accessibilityLabel="Try loading the group's notes again"
          disabled={query.isFetching}
          onPress={() => void query.refetch()}
        />
      </View>
    </View>
  );
}

type GroupQuery = UseQueryResult<WorkspaceGroup>;

interface SectionProps extends Shared {
  compact: boolean;
  now: number;
  query: GroupQuery;
  openDialog: (target: EntryTarget) => void;
}

/** "Shared in <group>", or the one line for a project without a group. */
export function GroupSection({ compact, query, openDialog, now, ...shared }: SectionProps) {
  const { styles, theme, workspaceId } = shared;
  const queryClient = useQueryClient();
  const [showProjects, setShowProjects] = useState(false);
  const [listChanged, setListChanged] = useState<ListNotice | null>(null);
  // It's here and not in the entry's row, which goes away with the entry. The number makes each one start fresh.
  const [deleting, setDeleting] = useState<(Deleting & { number: number }) | null>(null);
  const state = query.data;
  const shownList = state?.status === "member" ? state.audience.fingerprint : undefined;
  useEffect(() => {
    setListChanged((last) => noticeAfterLoad(last, shownList, query.dataUpdatedAt));
  }, [shownList, query.dataUpdatedAt]);

  function showAudience(audience: GroupAudience | null) {
    setListChanged(audience && { fingerprint: audience.fingerprint, at: Date.now() });
    if (!audience) return;
    setShowProjects(true);
    queryClient.setQueryData<WorkspaceGroup>(groupQueryKey(workspaceId), (last) =>
      last?.status === "member" ? { ...last, audience } : last,
    );
  }

  const failed = query.isError ? (
    <LoadFailed styles={styles} theme={theme} reason={errorMessage(query.error, "unknown error")} query={query} />
  ) : null;

  let content = failed;
  if (state?.status === "none" || state?.status === "unclear") {
    content = (
      <>
        {failed}
        <LinkLine
          styles={styles}
          text={noGroupText(state)!}
          link={state.status === "none" ? "Set up groups" : "Fix in Groups"}
          onPress={openGroupsSettings}
        />
      </>
    );
  } else if (state?.status === "unavailable") {
    content = (
      <Text style={[styles.notice, { color: theme.colors.statusDanger }]} selectable>
        {noGroupText(state)}
      </Text>
    );
  } else if (state?.status === "member") {
    const { group, audience, notes } = state;
    content = (
      <View style={styles.recent}>
        <SectionTitle styles={styles}>{`Shared in ${group.name}`}</SectionTitle>
        <Pressable
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={`${seeText(audience.projects)} ${showProjects ? "Hide" : "Show"} the list`}
          accessibilityState={{ expanded: showProjects }}
          aria-expanded={showProjects}
          onPress={() => setShowProjects((v) => !v)}
          style={styles.toggle}
        >
          <Icon name={showProjects ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
          <Text style={styles.meta}>{seeText(audience.projects)}</Text>
        </Pressable>
        {listChanged ? (
          <Text style={[styles.warning, { paddingHorizontal: styles.pad }]} accessibilityRole="alert" accessibilityLiveRegion="polite">
            {listChangedText("undo")}
          </Text>
        ) : null}
        {showProjects
          ? projectLabels(audience.projects).map((label, index) => (
              <Text key={audience.projects[index].key} style={[styles.meta, { paddingHorizontal: styles.pad + 18 }]} selectable>
                {label}
              </Text>
            ))
          : null}
        {failed}
        {notes.status === "failed" ? (
          <LoadFailed styles={styles} theme={theme} reason={notes.reason} query={query} />
        ) : (
          <ReadyNotes
            {...shared}
            member={state}
            notes={notes}
            now={now}
            openDialog={openDialog}
            onDelete={(next) => setDeleting((last) => ({ ...next, number: (last?.number ?? 0) + 1 }))}
            onAudience={showAudience}
          />
        )}
      </View>
    );
  }

  return (
    <>
      {content}
      {deleting ? (
        <DeleteDialog
          key={deleting.number}
          workspaceId={workspaceId}
          theme={theme}
          compact={compact}
          onChanged={shared.onChanged}
          groupId={deleting.groupId}
          item={deleting.item}
          audience={deleting.audience}
        />
      ) : null}
    </>
  );
}
