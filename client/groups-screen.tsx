import type { RpcOutput } from "@getpaseo/plugin";
import { type PluginSurfaceProps, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  GROUP_ABOUT_MAX,
  GROUP_ID_MAX,
  GROUP_NAME_MAX,
  type GroupCard,
  createGroupRpc,
  deleteGroupRpc,
  editGroupRpc,
  listGroupsRpc,
  reconnectMemberRpc,
  watchGroupsSubscription,
} from "../shared/groups";
import {
  type GroupEdits,
  NO_EDITS,
  type ProjectChoice,
  changeLines,
  chosenIds,
  countLine,
  deleteText,
  deleteTitle,
  dropProjects,
  fieldValues,
  joiningText,
  memberProblems,
  projectChoices,
  reconnectTargets,
  toggleProject,
  unreadableText,
  usageLine,
} from "./groups-format";

type Theme = PluginSurfaceProps["theme"];
type GroupList = Extract<RpcOutput<typeof listGroupsRpc>, { status: "ready" }>;
type Busy = "save" | "delete" | "reconnect";

const SAVE_FAILED = "Could not save. Your text is still here.";

interface EditorState {
  /** The group as last listed, so the form survives when the group is deleted. Null for a new group. */
  card: GroupCard | null;
  /** The version the user is editing. Only moves on after they were told about a change. */
  revision: string;
  edits: GroupEdits;
  message: string | null;
}

function useStyles(theme: Theme, compact: boolean) {
  return useMemo(() => {
    const { colors } = theme;
    return {
      scroll: { flex: 1, backgroundColor: colors.surface0 },
      scrollContent: { padding: compact ? 16 : 24, gap: 16 },
      section: { gap: 8 },
      heading: { color: colors.foreground, fontSize: 16, fontWeight: "600" as const },
      title: { color: colors.foreground, fontSize: 14, fontWeight: "600" as const },
      text: { color: colors.foreground, fontSize: 13, lineHeight: 19 },
      hint: { color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 },
      mono: { color: colors.foregroundMuted, fontSize: 12, fontFamily: "monospace" },
      warning: { color: colors.statusWarning, fontSize: 13, lineHeight: 19 },
      error: { color: colors.statusDanger, fontSize: 13, lineHeight: 19 },
      card: {
        padding: compact ? 12 : 16,
        gap: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      },
      actions: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8, marginTop: 4 },
      // The main button comes first, so it's on top when they stack.
      formActions: compact
        ? { gap: 8 }
        : { flexDirection: "row" as const, justifyContent: "flex-end" as const, gap: 8 },
      button: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: compact ? 10 : 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      },
      buttonMain: { backgroundColor: colors.accent, borderColor: colors.accent },
      buttonDanger: { borderColor: colors.statusDanger },
      buttonText: { color: colors.foreground, fontSize: 13 },
      buttonTextMain: { color: colors.accentForeground, fontSize: 13, fontWeight: "600" as const },
      buttonTextDanger: { color: colors.statusDanger, fontSize: 13 },
      off: { opacity: 0.5 },
      label: { color: colors.foreground, fontSize: 13, fontWeight: "600" as const },
      field: { gap: 4 },
      input: {
        color: colors.foreground,
        // Phones zoom in on a smaller one.
        fontSize: compact ? 16 : 13,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 8,
        backgroundColor: colors.surface1,
      },
      list: { borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 },
      divided: { borderTopWidth: 1, borderTopColor: colors.border },
      choice: {
        flexDirection: "row" as const,
        alignItems: "flex-start" as const,
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: compact ? 12 : 8,
      },
      // minWidth lets long names and paths wrap.
      choiceBody: { flex: 1, minWidth: 0, gap: 2 },
      missing: { paddingHorizontal: 12, paddingVertical: compact ? 12 : 8, gap: 6 },
      box: {
        width: 18,
        height: 18,
        borderRadius: 4,
        borderWidth: 2,
        borderColor: colors.foregroundMuted,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      round: { borderRadius: 9 },
      boxOn: { borderColor: colors.accent, backgroundColor: colors.accent },
    };
  }, [theme, compact]);
}

type Styles = ReturnType<typeof useStyles>;

interface Look {
  styles: Styles;
  theme: Theme;
}

function Button({
  styles,
  theme,
  label,
  accessibilityLabel = label,
  icon,
  kind,
  disabled,
  busy,
  onPress,
}: Look & {
  label: string;
  accessibilityLabel?: string;
  icon?: string;
  kind?: "main" | "danger";
  disabled?: boolean;
  busy?: boolean;
  onPress: () => void;
}) {
  const off = !!disabled || !!busy;
  const text = kind === "main" ? styles.buttonTextMain : kind === "danger" ? styles.buttonTextDanger : styles.buttonText;
  return (
    <Pressable
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: off, busy: !!busy }}
      aria-busy={!!busy}
      disabled={off}
      onPress={onPress}
      style={[
        styles.button,
        kind === "main" ? styles.buttonMain : kind === "danger" ? styles.buttonDanger : null,
        off ? styles.off : null,
      ]}
    >
      {icon ? <Icon name={icon} size={14} color={kind === "danger" ? theme.colors.statusDanger : kind === "main" ? theme.colors.accentForeground : theme.colors.foreground} /> : null}
      <Text style={text}>{label}</Text>
    </Pressable>
  );
}

function ErrorText({ styles, children }: { styles: Styles; children: string }) {
  return (
    <Text accessibilityRole="alert" style={styles.error} selectable>
      {children}
    </Text>
  );
}

function Field({
  styles,
  theme,
  label,
  hint,
  value,
  maxLength,
  disabled,
  code,
  onChange,
}: Look & {
  label: string;
  hint?: string;
  value: string;
  maxLength: number;
  disabled: boolean;
  /** An id: no capitals or corrections from the keyboard. */
  code?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={hint}
        value={value}
        onChangeText={onChange}
        maxLength={maxLength}
        editable={!disabled}
        autoCapitalize={code ? "none" : undefined}
        autoCorrect={code ? false : undefined}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={[styles.input, disabled ? styles.off : null]}
      />
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

function ChoiceRow({
  styles,
  theme,
  choice,
  role,
  checked,
  disabled,
  divided,
  onPress,
}: Look & {
  choice: ProjectChoice;
  role: "checkbox" | "radio";
  checked: boolean;
  disabled: boolean;
  divided: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={choice.hint ? `${choice.label}. ${choice.hint}` : choice.label}
      accessibilityState={{ checked, disabled }}
      aria-checked={checked}
      disabled={disabled}
      onPress={onPress}
      style={[styles.choice, divided ? styles.divided : null, disabled ? styles.off : null]}
    >
      <View style={[styles.box, role === "radio" ? styles.round : null, checked ? styles.boxOn : null]}>
        {checked ? <Icon name="Check" size={12} color={theme.colors.accentForeground} /> : null}
      </View>
      <View style={styles.choiceBody}>
        <Text style={styles.text}>{choice.label}</Text>
        {choice.hint ? <Text style={choice.status === "unclear" ? styles.warning : styles.hint}>{choice.hint}</Text> : null}
      </View>
    </Pressable>
  );
}

function CardView({
  styles,
  theme,
  card,
  problems,
  confirming,
  error,
  busy,
  onEdit,
  onAskDelete,
  onCancelDelete,
  onDelete,
}: Look & {
  card: GroupCard;
  problems: string[];
  confirming: boolean;
  error: string | null;
  busy: Busy | null;
  onEdit: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}) {
  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>{card.name}</Text>
      <Text style={styles.mono} selectable>{card.id}</Text>
      {card.about ? <Text style={styles.text}>{card.about}</Text> : null}
      <Text style={styles.hint}>{countLine(card)}</Text>
      {card.members.length === 0 ? <Text style={styles.hint}>No projects yet, so nobody sees these notes.</Text> : null}
      {card.usage ? <Text style={styles.hint}>{usageLine(card.usage)}</Text> : null}
      {problems.map((problem) => (
        <Text key={problem} style={styles.warning}>{problem}</Text>
      ))}
      {card.loadError !== null ? <Text style={styles.error}>Could not load the group's notes: {card.loadError}</Text> : null}
      {confirming ? (
        <View style={[styles.section, { marginTop: 8 }]}>
          <View accessibilityRole="alert">
            <Text style={styles.title}>{deleteTitle(card)}</Text>
            <Text style={styles.text}>{deleteText(card)}</Text>
          </View>
          {error ? <ErrorText styles={styles}>{error}</ErrorText> : null}
          <View style={styles.formActions}>
            <Button
              styles={styles}
              theme={theme}
              kind="danger"
              label={busy === "delete" ? "Deleting..." : "Delete group"}
              accessibilityLabel={`Delete group ${card.name}`}
              busy={busy === "delete"}
              disabled={busy !== null}
              onPress={onDelete}
            />
            <Button
              styles={styles}
              theme={theme}
              label="Cancel"
              accessibilityLabel={`Keep ${card.name}`}
              disabled={busy !== null}
              onPress={onCancelDelete}
            />
          </View>
        </View>
      ) : (
        <View style={styles.actions}>
          <Button
            styles={styles}
            theme={theme}
            icon="Pencil"
            label="Edit"
            accessibilityLabel={`Edit ${card.name}`}
            disabled={busy !== null}
            onPress={onEdit}
          />
          <Button
            styles={styles}
            theme={theme}
            icon="Trash2"
            kind="danger"
            label="Delete"
            accessibilityLabel={`Delete ${card.name}`}
            disabled={busy !== null}
            onPress={onAskDelete}
          />
        </View>
      )}
    </View>
  );
}

/** A member Paseo doesn't know any more. */
function MissingRow({
  styles,
  theme,
  choice,
  choices,
  entryCount,
  divided,
  busy,
  onToggle,
  onReconnect,
}: Look & {
  choice: ProjectChoice;
  choices: ProjectChoice[];
  entryCount: number | null;
  divided: boolean;
  busy: Busy | null;
  onToggle: () => void;
  onReconnect: (target: ProjectChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [targetKey, setTargetKey] = useState<string | null>(null);
  const targets = reconnectTargets(choices);
  const target = targets.find((item) => item.key === targetKey);
  const disabled = busy !== null;
  return (
    <View style={[styles.missing, divided ? styles.divided : null]}>
      <Text style={styles.warning}>{choice.name}: not in Paseo any more</Text>
      {choice.checked ? null : <Text style={styles.hint}>Will be removed when you save.</Text>}
      {choice.checked && open ? (
        <View style={styles.section}>
          <Text style={styles.hint}>
            {targets.length
              ? `Pick the project that takes the place of ${choice.name}. This is saved right away.`
              : "Every project in Paseo is already in a group."}
          </Text>
          {targets.length ? (
            <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel={`Project that replaces ${choice.name}`}>
              {targets.map((item, index) => (
                <ChoiceRow
                  key={item.key}
                  styles={styles}
                  theme={theme}
                  choice={item}
                  role="radio"
                  checked={item === target}
                  disabled={disabled}
                  divided={index > 0}
                  onPress={() => setTargetKey(item.key)}
                />
              ))}
            </View>
          ) : null}
          {target ? <Text style={styles.warning}>{joiningText([target], choices, entryCount)}</Text> : null}
          <View style={styles.formActions}>
            <Button
              styles={styles}
              theme={theme}
              kind="main"
              label={busy === "reconnect" ? "Reconnecting..." : "Reconnect"}
              accessibilityLabel={target ? `Reconnect ${choice.name} as ${target.name}` : `Reconnect ${choice.name}`}
              busy={busy === "reconnect"}
              disabled={disabled || !target}
              onPress={() => target && onReconnect(target)}
            />
            <Button
              styles={styles}
              theme={theme}
              label="Cancel"
              accessibilityLabel={`Cancel reconnecting ${choice.name}`}
              disabled={disabled}
              onPress={() => setOpen(false)}
            />
          </View>
        </View>
      ) : (
        <View style={styles.actions}>
          {choice.checked ? (
            <Button
              styles={styles}
              theme={theme}
              label="Reconnect"
              accessibilityLabel={`Choose a project to reconnect ${choice.name}`}
              disabled={disabled}
              onPress={() => setOpen(true)}
            />
          ) : null}
          <Button
            styles={styles}
            theme={theme}
            label={choice.checked ? "Remove" : "Keep"}
            accessibilityLabel={`${choice.checked ? "Remove" : "Keep"} ${choice.name}`}
            disabled={disabled}
            onPress={onToggle}
          />
        </View>
      )}
    </View>
  );
}

function Editor({
  styles,
  theme,
  state,
  list,
  listProblem,
  busy,
  onEdits,
  onSave,
  onCancel,
  onReconnect,
}: Look & {
  state: EditorState;
  list: GroupList;
  listProblem: string | null;
  busy: Busy | null;
  onEdits: (edits: GroupEdits) => void;
  onSave: (values: ReturnType<typeof fieldValues>, projectIds: string[]) => void;
  onCancel: () => void;
  onReconnect: (member: ProjectChoice, target: ProjectChoice) => void;
}) {
  const { card, edits, message } = state;
  const gone = card !== null && !list.groups.some((group) => group.id === card.id);
  const values = fieldValues(card, edits);
  const choices = projectChoices(card, list.projects, edits);
  const lines = changeLines(card, choices);
  const disabled = busy !== null;
  const ready = !gone && !!values.name.trim() && !!values.id.trim() && lines.problems.length === 0;
  return (
    <>
      <View>
        <Text accessibilityRole="header" style={styles.heading}>{card ? `Edit ${card.name}` : "New group"}</Text>
        {card ? <Text style={styles.mono} selectable>{card.id}</Text> : null}
      </View>
      <Field
        styles={styles}
        theme={theme}
        label="Name"
        value={values.name}
        maxLength={GROUP_NAME_MAX}
        disabled={disabled}
        onChange={(name) => onEdits({ ...edits, name })}
      />
      <Field
        styles={styles}
        theme={theme}
        label="About"
        hint="Agents in the group see the name, the id and this line."
        value={values.about}
        maxLength={GROUP_ABOUT_MAX}
        disabled={disabled}
        onChange={(about) => onEdits({ ...edits, about })}
      />
      {card ? null : (
        <Field
          styles={styles}
          theme={theme}
          label="Id"
          hint="Used in references like example-sites/d1. You can't change it later, so leave client names out."
          value={values.id}
          maxLength={GROUP_ID_MAX}
          disabled={disabled}
          code
          onChange={(id) => onEdits({ ...edits, id })}
        />
      )}
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.label}>Projects</Text>
        {choices.length === 0 ? <Text style={styles.hint}>Paseo has no projects yet.</Text> : (
          <View style={styles.list}>
            {choices.map((choice, index) =>
              choice.status === "missing" ? (
                <MissingRow
                  key={`missing:${choice.key}`}
                  styles={styles}
                  theme={theme}
                  choice={choice}
                  choices={choices}
                  entryCount={card?.entryCount ?? null}
                  divided={index > 0}
                  busy={busy}
                  onToggle={() => onEdits(toggleProject(edits, choice))}
                  onReconnect={(target) => onReconnect(choice, target)}
                />
              ) : (
                <ChoiceRow
                  key={`${choice.status}:${choice.key}`}
                  styles={styles}
                  theme={theme}
                  choice={choice}
                  role="checkbox"
                  checked={choice.checked}
                  disabled={disabled || choice.disabled}
                  divided={index > 0}
                  onPress={() => onEdits(toggleProject(edits, choice))}
                />
              ),
            )}
          </View>
        )}
      </View>
      {lines.joining ? <Text style={styles.warning}>{lines.joining}</Text> : null}
      {lines.leaving ? <Text style={styles.warning}>{lines.leaving}</Text> : null}
      {lines.problems.map((problem) => <ErrorText key={problem} styles={styles}>{problem}</ErrorText>)}
      {gone ? <ErrorText styles={styles}>This group doesn't exist any more.</ErrorText> : null}
      {listProblem && listProblem !== message ? <ErrorText styles={styles}>{listProblem}</ErrorText> : null}
      {message && !gone && !lines.problems.includes(message) ? <ErrorText styles={styles}>{message}</ErrorText> : null}
      <View style={styles.formActions}>
        <Button
          styles={styles}
          theme={theme}
          kind="main"
          label={busy === "save" ? "Saving..." : "Save"}
          accessibilityLabel={card ? `Save ${card.name}` : "Save the new group"}
          busy={busy === "save"}
          disabled={disabled || !ready}
          onPress={() => onSave(values, chosenIds(choices))}
        />
        <Button
          styles={styles}
          theme={theme}
          label="Cancel"
          accessibilityLabel={card ? `Cancel editing ${card.name}` : "Cancel the new group"}
          disabled={disabled}
          onPress={onCancel}
        />
      </View>
    </>
  );
}

export function GroupsScreen({ theme, layout }: PluginSurfaceProps) {
  const styles = useStyles(theme, layout.compact);
  const toast = useToast();
  const listGroups = useRpc(listGroupsRpc);
  const createGroup = useRpc(createGroupRpc);
  const editGroup = useRpc(editGroupRpc);
  const reconnectMember = useRpc(reconnectMemberRpc);
  const deleteGroup = useRpc(deleteGroupRpc);
  /** The last list that could be read. It stays when a later load fails, so an open form does too. */
  const [list, setList] = useState<GroupList | null>(null);
  const [problem, setProblem] = useState<{ text: string; broken: boolean } | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  // The state only turns a button off with the next render, so a fast second press needs this.
  const running = useRef(false);
  const missedChange = useRef(false);
  const lastLoad = useRef(0);

  /** `apply` runs together with the new list, so the form closes in the same step. */
  async function load(apply?: () => void): Promise<GroupList | null> {
    const number = ++lastLoad.current;
    missedChange.current = false;
    let result: RpcOutput<typeof listGroupsRpc> | null = null;
    try {
      result = await listGroups({});
    } catch (error) {
      console.error("[project-memory] could not load the groups", error);
    }
    apply?.();
    // An older request may have read the groups before the change.
    if (number === lastLoad.current) {
      if (result?.status === "ready") {
        const { groups } = result;
        setList(result);
        setEditor((current) =>
          current?.card ? { ...current, card: groups.find((group) => group.id === current.card?.id) ?? current.card } : current,
        );
      }
      setProblem(
        !result
          ? { text: "Could not load the groups.", broken: false }
          : result.status === "unavailable"
            ? { text: unreadableText(result.path), broken: true }
            : null,
      );
    }
    return result?.status === "ready" ? result : null;
  }

  /** Reloads after a change elsewhere. Waits for a running save, which loads the list itself. */
  function reload() {
    if (running.current) missedChange.current = true;
    else void load();
  }

  const watching = useSubscription(watchGroupsSubscription, {}, reload);
  // Also when the connection comes back, since changes in between didn't arrive.
  useEffect(reload, [watching.status]);

  async function run(kind: Busy, task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(kind);
    try {
      await task();
    } finally {
      running.current = false;
      setBusy(null);
      if (missedChange.current) void load();
    }
  }

  function openEditor(card: GroupCard | null) {
    setNotice(null);
    setConfirming(null);
    setEditor({ card, revision: card?.revision ?? "", edits: NO_EDITS, message: null });
    // Paseo doesn't report new projects here, so look for them now.
    reload();
  }

  const patchEditor = (patch: (current: EditorState) => Partial<EditorState>) =>
    setEditor((current) => (current ? { ...current, ...patch(current) } : current));

  const revisionIn = (fresh: GroupList | null, id: string, before: string) =>
    fresh?.groups.find((group) => group.id === id)?.revision ?? before;

  function save(state: EditorState, { id, name, about }: ReturnType<typeof fieldValues>, projectIds: string[]) {
    void run("save", async () => {
      patchEditor(() => ({ message: null }));
      try {
        const result = state.card
          ? await editGroup({ id, revision: state.revision, name, about, projectIds })
          : await createGroup({ id, name, about, projectIds });
        if (result.status === "saved") {
          toast.show(`Saved ${name.trim()}`, { variant: "success" });
          await load(() => setEditor(null));
          return;
        }
        // Show what's true now next to the message, and keep what the user typed.
        const fresh = await load();
        patchEditor((current) => ({
          message: result.message,
          revision: result.status === "changed" ? revisionIn(fresh, id, current.revision) : current.revision,
        }));
      } catch (error) {
        console.error("[project-memory] could not save a group", error);
        patchEditor(() => ({ message: SAVE_FAILED }));
      }
    });
  }

  function reconnect({ card, revision }: EditorState, member: ProjectChoice, target: ProjectChoice) {
    if (!card) return;
    void run("reconnect", async () => {
      patchEditor(() => ({ message: null }));
      try {
        const result = await reconnectMember({ id: card.id, revision, from: [...member.projectIds], to: [...target.projectIds] });
        const fresh = await load();
        patchEditor((current) => ({
          message: result.status === "saved" ? null : result.message,
          revision: result.status === "refused" ? current.revision : revisionIn(fresh, card.id, current.revision),
          edits: result.status === "saved" ? dropProjects(current.edits, [...member.projectIds, ...target.projectIds]) : current.edits,
        }));
        if (result.status === "saved") toast.show(`Reconnected ${target.name}`, { variant: "success" });
      } catch (error) {
        console.error("[project-memory] could not reconnect a project", error);
        patchEditor(() => ({ message: SAVE_FAILED }));
      }
    });
  }

  function remove(card: GroupCard) {
    void run("delete", async () => {
      setNotice(null);
      try {
        const result = await deleteGroup({ id: card.id });
        if (result.status === "refused") {
          setNotice(result.message);
          await load();
          return;
        }
        if (result.folderLeft) {
          setNotice(`${card.name} is deleted, but its folder could not be removed: ${result.folderLeft}. Delete it yourself.`);
        } else {
          toast.show(`Deleted ${card.name}`, { variant: "success" });
        }
        await load(() => setConfirming(null));
      } catch (error) {
        console.error("[project-memory] could not delete a group", error);
        setNotice("Could not delete the group.");
      }
    });
  }

  const look: Look = { styles, theme };
  const retry = <Button {...look} label="Try again" accessibilityLabel="Load the groups again" disabled={busy !== null} onPress={reload} />;

  if (editor && list) {
    return (
      <ScrollView key="editor" style={styles.scroll} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <Editor
          {...look}
          state={editor}
          list={list}
          listProblem={problem?.text ?? null}
          busy={busy}
          onEdits={(edits) => patchEditor(() => ({ edits }))}
          onSave={(values, projectIds) => save(editor, values, projectIds)}
          onCancel={() => setEditor(null)}
          onReconnect={(member, target) => reconnect(editor, member, target)}
        />
      </ScrollView>
    );
  }

  if (!list && !problem) return <Loading />;

  // A broken file means nobody gets shared notes, so old cards would be wrong.
  const shown = problem?.broken ? null : list;
  const noticeInCard = shown?.groups.some((group) => group.id === confirming) ?? false;
  return (
    <ScrollView key="list" style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      <Text style={styles.hint}>
        Groups let projects share notes. Only you can add or change shared notes. Agents can read them.
      </Text>
      {problem ? (
        <View style={styles.section}>
          <ErrorText styles={styles}>{problem.text}</ErrorText>
          <View style={styles.actions}>{retry}</View>
        </View>
      ) : null}
      {notice && !noticeInCard ? <ErrorText styles={styles}>{notice}</ErrorText> : null}
      {shown ? (
        <>
          {shown.groups.length === 0 ? (
            <Text style={styles.text}>
              No groups yet. Make one for projects that should share notes, like the repos of one product.
            </Text>
          ) : null}
          {shown.groups.map((card) => (
            <CardView
              key={card.id}
              {...look}
              card={card}
              problems={memberProblems(card, shown.projects)}
              confirming={confirming === card.id}
              error={notice}
              busy={busy}
              onEdit={() => openEditor(card)}
              onAskDelete={() => {
                setNotice(null);
                setConfirming(card.id);
              }}
              onCancelDelete={() => {
                setNotice(null);
                setConfirming(null);
              }}
              onDelete={() => remove(card)}
            />
          ))}
          <View style={styles.actions}>
            <Button {...look} icon="Plus" kind="main" label="New group" disabled={busy !== null} onPress={() => openEditor(null)} />
          </View>
        </>
      ) : null}
    </ScrollView>
  );
}
