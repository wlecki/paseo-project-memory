import { type PluginWorkspacePanelProps, useRpc } from "@getpaseo/plugin/client";
import { Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { APPLIES_MAX, checkGroupEntryRpc, entryVersion, groupEntryRef, saveGroupEntryRpc, type GroupEntry } from "../shared/groups";
import {
  DECISION_DETAILS_MAX,
  DECISION_TITLE_MAX,
  DECISION_WHY_MAX,
  MEMORY_BODY_MAX,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
  deleteEntryRpc,
} from "../shared/memory";
import { errorMessage } from "./format";
import {
  DIALOG_WORDS,
  EMPTY_FORM,
  SAVE_FAILED,
  afterCheck,
  afterSave,
  canReview,
  currentText,
  draftOf,
  editForm,
  entryMeta,
  keepsOriginalText,
  loadCurrent,
  notErasedText,
  reopenDialog,
  savedText,
  shareForm,
  willSeeText,
  type DialogState,
  type EntryForm,
} from "./group-format";
import type { SavedEntry } from "./query";

type Theme = PluginWorkspacePanelProps["theme"];

// Parts. The delete dialog uses them too. They have their own styles, because a chat row has no panel styles.

export function useDialogStyles(theme: Theme, compact: boolean) {
  return useMemo(
    () => ({
      content: { padding: compact ? 16 : 20, gap: 14 },
      text: { color: theme.colors.foreground, fontSize: 13, lineHeight: 19 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      problem: { color: theme.colors.statusDanger, fontSize: 13, lineHeight: 19 },
      strong: { color: theme.colors.foreground, fontSize: 13, lineHeight: 19, fontWeight: "600" as const },
      field: { gap: 4 },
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
      tall: { minHeight: 96, textAlignVertical: "top" as const },
      segments: { flexDirection: "row" as const, gap: 6 },
      segment: {
        paddingHorizontal: compact ? 14 : 10,
        paddingVertical: compact ? 8 : 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      segmentOn: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
      segmentText: { color: theme.colors.foreground, fontSize: 12 },
      segmentTextOn: { color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" as const },
      option: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8, paddingVertical: compact ? 8 : 4 },
      // minWidth lets a long line wrap instead of pushing the control off the screen.
      optionBody: { flex: 1, minWidth: 0, gap: 2 },
      radio: {
        width: 16,
        height: 16,
        borderRadius: 8,
        borderWidth: 2,
        borderColor: theme.colors.foregroundMuted,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      radioOn: { borderColor: theme.colors.accent },
      radioDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.accent },
      track: {
        width: 40,
        height: 24,
        borderRadius: 12,
        padding: 3,
        justifyContent: "center" as const,
        alignItems: "flex-start" as const,
        backgroundColor: theme.colors.foregroundMuted,
      },
      trackOn: { alignItems: "flex-end" as const, backgroundColor: theme.colors.accent },
      knob: { width: 18, height: 18, borderRadius: 9, backgroundColor: theme.colors.surface0 },
      box: {
        padding: 10,
        gap: 4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      warningBox: { borderColor: theme.colors.statusWarning },
      code: { color: theme.colors.foreground, fontSize: 12, lineHeight: 17, fontFamily: "monospace" },
      buttons: compact
        ? { flexDirection: "column" as const, gap: 8 }
        : { flexDirection: "row" as const, flexWrap: "wrap" as const, justifyContent: "flex-end" as const, gap: 8 },
      button: {
        alignItems: "center" as const,
        justifyContent: "center" as const,
        paddingHorizontal: 12,
        paddingVertical: compact ? 11 : 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      buttonMain: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
      buttonDanger: { borderColor: theme.colors.statusDanger },
      buttonText: { color: theme.colors.foreground, fontSize: 13 },
      buttonTextMain: { color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" as const },
      buttonTextDanger: { color: theme.colors.statusDanger, fontSize: 13, fontWeight: "600" as const },
      off: { opacity: 0.5 },
    }),
    [theme, compact],
  );
}

export type DialogStyles = ReturnType<typeof useDialogStyles>;

export function DialogButton({
  styles,
  label,
  look,
  disabled = false,
  busy = false,
  onPress,
}: {
  styles: DialogStyles;
  label: string;
  look?: "main" | "danger";
  disabled?: boolean;
  busy?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      aria-busy={busy}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        look === "main" ? styles.buttonMain : look === "danger" ? styles.buttonDanger : null,
        disabled ? styles.off : null,
      ]}
    >
      <Text style={look === "main" ? styles.buttonTextMain : look === "danger" ? styles.buttonTextDanger : styles.buttonText}>
        {label}
      </Text>
    </Pressable>
  );
}

export function EraseSwitch({
  styles,
  hint,
  value,
  disabled,
  onChange,
}: {
  styles: DialogStyles;
  hint: string;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel="Also erase the old text"
      accessibilityHint={hint}
      accessibilityState={{ checked: value, disabled }}
      aria-checked={value}
      disabled={disabled}
      onPress={() => onChange(!value)}
      style={[styles.option, disabled ? styles.off : null]}
    >
      <View style={styles.optionBody}>
        <Text style={styles.text}>Also erase the old text</Text>
        <Text style={styles.muted}>{hint}</Text>
      </View>
      <View style={[styles.track, value ? styles.trackOn : null]}>
        <View style={styles.knob} />
      </View>
    </Pressable>
  );
}

export function Problem({ styles, children }: { styles: DialogStyles; children: string | null }) {
  if (!children) return null;
  return (
    <Text style={styles.problem} accessibilityRole="alert" accessibilityLiveRegion="polite" selectable>
      {children}
    </Text>
  );
}

/** The entry as it is now, when it isn't the one the dialog was opened with. */
export function CurrentEntry({ styles, groupId, item }: { styles: DialogStyles; groupId: string; item: GroupEntry }) {
  return (
    <View style={[styles.box, styles.warningBox]}>
      <Text style={styles.strong}>The current text:</Text>
      <Text style={styles.muted}>{entryMeta(groupId, item)}</Text>
      <Text style={styles.text} selectable>
        {currentText(item)}
      </Text>
    </View>
  );
}

/** Files that may still have the old text. */
export function NotErased({ styles, paths }: { styles: DialogStyles; paths: string[] }) {
  return (
    <View style={styles.field}>
      <Problem styles={styles}>{notErasedText(paths)}</Problem>
      {paths.map((path) => (
        <Text key={path} style={styles.code} selectable>
          {path}
        </Text>
      ))}
    </View>
  );
}

interface FieldProps {
  styles: DialogStyles;
  theme: Theme;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  maxLength: number;
  tall?: boolean;
  placeholder?: string;
}

function Field({ styles, theme, label, value, disabled, onChange, maxLength, tall, placeholder }: FieldProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.muted}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        editable={!disabled}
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

function Segments<Value extends string>({
  styles,
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  styles: DialogStyles;
  label: string;
  options: readonly { value: Value; label: string }[];
  value: Value;
  disabled: boolean;
  onChange: (value: Value) => void;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.muted}>{label}</Text>
      <View style={styles.segments} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map((option) => {
          const on = option.value === value;
          return (
            <Pressable
              key={option.value}
              hitSlop={4}
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{ checked: on, disabled }}
              aria-checked={on}
              disabled={disabled}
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

const KINDS = [
  { value: "memory", label: "Note" },
  { value: "decision", label: "Decision" },
] as const;

const TYPES = [
  { value: "context", label: "Context" },
  { value: "gotcha", label: "Gotcha" },
] as const;

const SCOPES = [
  { value: "all", label: "All projects in this group" },
  { value: "some", label: "Only some" },
] as const;

interface FormProps {
  styles: DialogStyles;
  theme: Theme;
  form: EntryForm;
  disabled: boolean;
  onChange: (patch: Partial<EntryForm>) => void;
}

function Scope({ styles, theme, form, disabled, onChange }: FormProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.strong}>Where does it apply?</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Where does it apply?">
        {SCOPES.map(({ value, label }) => {
          const on = form.scope === value;
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked: on, disabled }}
              aria-checked={on}
              disabled={disabled}
              onPress={() => onChange({ scope: value })}
              style={styles.option}
            >
              <View style={[styles.radio, on ? styles.radioOn : null]}>{on ? <View style={styles.radioDot} /> : null}</View>
              <Text style={[styles.text, styles.optionBody]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
      {form.scope === "some" ? (
        <TextInput
          accessibilityLabel="Which projects it applies to"
          value={form.applies}
          editable={!disabled}
          onChangeText={(applies) => onChange({ applies })}
          maxLength={APPLIES_MAX}
          multiline
          placeholder="For example: sites that use the product feed"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={styles.input}
        />
      ) : null}
    </View>
  );
}

function EntryFields(props: FormProps) {
  const { styles, theme, form, disabled, onChange } = props;
  const note = form.kind === "memory";
  const field = { styles, theme, disabled };
  return (
    <>
      <Field
        {...field}
        label="Title"
        value={form.title}
        onChange={(title) => onChange({ title })}
        maxLength={note ? MEMORY_TITLE_MAX : DECISION_TITLE_MAX}
      />
      <Field
        {...field}
        label={note ? "Description" : "Why"}
        value={form.summary}
        onChange={(summary) => onChange({ summary })}
        maxLength={note ? MEMORY_DESCRIPTION_MAX : DECISION_WHY_MAX}
        placeholder={note ? undefined : "Optional"}
      />
      {note ? (
        <Segments
          styles={styles}
          label="Type"
          options={TYPES}
          value={form.type}
          disabled={disabled}
          onChange={(type) => onChange({ type })}
        />
      ) : null}
      <Field
        {...field}
        label={note ? "Body" : "Details"}
        value={form.body}
        onChange={(body) => onChange({ body })}
        maxLength={note ? MEMORY_BODY_MAX : DECISION_DETAILS_MAX}
        tall
        placeholder="Optional"
      />
      <Scope {...props} />
    </>
  );
}

// The dialog

interface GroupName {
  id: string;
  name: string;
}

export type EntryTarget =
  | { mode: "share"; group: GroupName; item: GroupEntry }
  | { mode: "add"; group: GroupName }
  | { mode: "edit"; group: GroupName; item: GroupEntry };

interface Draft {
  target: EntryTarget;
  state: DialogState;
}

function keyOf(target: EntryTarget): string {
  const entry = target.mode === "add" ? "" : `${target.item.kind}/${target.item.entry.id}`;
  return `${target.mode}/${target.group.id}/${entry}`;
}

function formOf(target: EntryTarget): EntryForm {
  if (target.mode === "add") return EMPTY_FORM;
  return target.mode === "share" ? shareForm(target.item) : editForm(target.item);
}

/** What an edit is based on. A new entry has nothing to compare with. */
function versionOf(target: EntryTarget): string | undefined {
  return target.mode === "edit" ? entryVersion(target.item) : undefined;
}

function titleOf(target: EntryTarget): string {
  if (target.mode === "share") return `Share with ${target.group.name}`;
  if (target.mode === "add") return `Add to ${target.group.name}`;
  return `Edit ${groupEntryRef(target.group.id, target.item.entry.id)}`;
}

/**
 * The drafts of every dialog opened so far. Call it in the panel or row: closing a dialog keeps its
 * draft for as long as that is mounted.
 */
export function useEntryDialogs() {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  // Keeps the key after closing, so the dialog doesn't go blank while it fades out.
  const [shown, setShown] = useState<{ key: string; open: boolean } | null>(null);
  return {
    shown,
    current: shown ? drafts[shown.key] : undefined,
    open(target: EntryTarget) {
      const key = keyOf(target);
      setDrafts((all) => ({ ...all, [key]: { target, state: reopenDialog(all[key]?.state, formOf(target), versionOf(target)) } }));
      setShown({ key, open: true });
    },
    close: () => setShown((last) => last && { ...last, open: false }),
    update(key: string, change: (state: DialogState) => DialogState) {
      setDrafts((all) => (all[key] ? { ...all, [key]: { ...all[key], state: change(all[key].state) } } : all));
    },
  };
}

interface DialogsProps {
  workspaceId: string;
  /** The key of the project whose entry is shared, when the caller knows it. */
  projectKey?: string;
  theme: Theme;
  compact: boolean;
  dialogs: ReturnType<typeof useEntryDialogs>;
  /** With the entry after a save in the group. */
  onChanged: (saved?: SavedEntry) => void;
}

/** The share, add and edit dialog. Plain state only, no query client, so a chat row can use it. */
export function EntryDialogs({ workspaceId, projectKey, theme, compact, dialogs, onChanged }: DialogsProps) {
  const styles = useDialogStyles(theme, compact);
  const toast = useToast();
  const checkEntry = useRpc(checkGroupEntryRpc);
  const saveEntry = useRpc(saveGroupEntryRpc);
  const deleteOriginal = useRpc(deleteEntryRpc);
  // A second press can come before the button is drawn as disabled.
  const running = useRef(new Set<string>());
  const shown = useRef(dialogs.shown);
  shown.current = dialogs.shown;

  if (!dialogs.shown || !dialogs.current) return null;
  const { key, open } = dialogs.shown;
  const { target, state } = dialogs.current;
  const { mode, group } = target;
  const words = DIALOG_WORDS[mode];
  const busy = state.busy !== null;
  const id = target.mode === "edit" ? target.item.entry.id : undefined;
  const at = { workspaceId, groupId: group.id };

  const isOpen = () => shown.current?.key === key && shown.current.open;
  const closeThis = () => {
    if (isOpen()) dialogs.close();
  };
  const change = (patch: Partial<DialogState>) => dialogs.update(key, (last) => ({ ...last, ...patch }));

  async function run(kind: NonNullable<DialogState["busy"]>, failed: (error: unknown) => string, task: () => Promise<void>) {
    if (running.current.has(key)) return;
    running.current.add(key);
    change({ busy: kind, problem: null });
    try {
      await task();
    } catch (error) {
      const problem = failed(error);
      change({ busy: null, problem });
      if (!isOpen()) toast.error(problem);
    } finally {
      running.current.delete(key);
    }
  }

  const check = () =>
    run("checking", () => SAVE_FAILED, async () => {
      const draft = draftOf(state.form);
      if (!draft) return change({ busy: null });
      const result = await checkEntry({ ...at, id, version: state.version, draft });
      dialogs.update(key, (last) => afterCheck(last, result));
      if (result.status === "entry-changed") onChanged();
    });

  const save = () =>
    run("saving", () => SAVE_FAILED, async () => {
      const { review } = state;
      if (!review) return change({ busy: null });
      const { fingerprint } = review.audience;
      const result = await saveEntry({
        ...at, id, version: state.version, draft: review.draft, fingerprint, erase: mode === "edit" && state.erase,
      });
      const next = afterSave(state, mode, group.id, result);
      dialogs.update(key, () => next);
      if (!next.saved) {
        if (next.problem && !isOpen()) toast.error(next.problem);
        if (result.status === "entry-changed") onChanged();
        return;
      }
      onChanged(result.status === "saved" ? { groupId: group.id, item: result.item } : undefined);
      // Sharing has one more step, and the paths of files with old text must stay readable.
      if (isOpen() && (mode === "share" || next.saved.notErased.length)) return;
      const { text, warning } = savedText(mode, next.saved);
      toast.show(text, { variant: warning ? "warning" : "success" });
      closeThis();
    });

  const removeOriginal = () =>
    run("deleting", (error) => errorMessage(error, "Could not delete the original."), async () => {
      if (target.mode !== "share") return;
      const original = target.item;
      const { undoSaved } = await deleteOriginal({ workspaceId, projectKey, kind: original.kind, id: original.entry.id });
      change({ busy: null });
      onChanged();
      if (undoSaved === false) toast.show("Change saved, but it can't be undone.", { variant: "warning" });
      else toast.show(`Deleted ${original.entry.id}. Undo it under Recent changes in the Memory panel.`, { variant: "success" });
      closeThis();
    });

  const button = { styles, disabled: busy };
  let body: ReactNode;
  if (state.step === "done" && state.saved) {
    const { ref, undoSaved, notErased } = state.saved;
    const keeps = target.mode === "share" ? keepsOriginalText(target.item) : null;
    body = (
      <>
        {mode === "share" ? (
          <>
            <Text style={styles.strong}>Shared as {ref}. The original is still in this project.</Text>
            <Text style={styles.text}>If you change the shared note later, this project still follows its original first.</Text>
            {keeps ? <Text style={styles.text}>{keeps}</Text> : null}
            {undoSaved ? null : <Text style={styles.muted}>Change saved, but it can't be undone.</Text>}
          </>
        ) : (
          <Text style={styles.strong}>Saved {ref}</Text>
        )}
        {notErased.length ? <NotErased styles={styles} paths={notErased} /> : null}
        <Problem styles={styles}>{state.problem}</Problem>
        <View style={styles.buttons}>
          {mode === "share" && !keeps ? (
            <>
              <DialogButton {...button} look="main" label="Keep it" onPress={closeThis} />
              <DialogButton
                {...button}
                look="danger"
                label={state.busy === "deleting" ? "Deleting…" : "Delete the original"}
                busy={state.busy === "deleting"}
                onPress={() => void removeOriginal()}
              />
            </>
          ) : (
            <DialogButton {...button} look="main" label="Close" onPress={closeThis} />
          )}
        </View>
      </>
    );
  } else if (state.step === "review" && state.review) {
    const { text, line, audience, similar } = state.review;
    body = (
      <>
        <View style={styles.field}>
          <Text style={styles.strong}>This exact text will be saved:</Text>
          <View style={styles.box}>
            <Text style={styles.code} selectable>
              {text}
            </Text>
          </View>
        </View>
        <View style={styles.field}>
          <Text style={styles.strong}>Agents see this line when it fits in the prompt.</Text>
          <View style={styles.box}>
            <Text style={styles.code} selectable>
              {line}
            </Text>
          </View>
        </View>
        <View style={styles.field}>
          <Text style={styles.text}>{willSeeText(audience.projects)}</Text>
          <Text style={styles.muted}>Projects you add to the group later will see it too.</Text>
        </View>
        {similar ? (
          <View style={[styles.box, styles.warningBox]}>
            <Text style={styles.strong}>The group already has something like this:</Text>
            <Text style={styles.muted}>{entryMeta(group.id, similar)}</Text>
            <Text style={styles.text}>{similar.entry.title}</Text>
            <Text style={styles.muted}>{similar.kind === "memory" ? similar.entry.description : similar.entry.why}</Text>
          </View>
        ) : null}
        <Problem styles={styles}>{state.problem}</Problem>
        <View style={styles.buttons}>
          {similar ? (
            <DialogButton
              {...button}
              look="main"
              label="Open it instead"
              onPress={() => dialogs.open({ mode: "edit", group, item: similar })}
            />
          ) : null}
          <DialogButton
            {...button}
            look={similar ? undefined : "main"}
            label={busy ? words.busy : similar ? words.anyway : words.save}
            busy={busy}
            onPress={() => void save()}
          />
          <DialogButton {...button} label="Back" onPress={() => change({ step: "text", review: null, problem: null })} />
          <DialogButton styles={styles} label="Cancel" onPress={closeThis} />
        </View>
      </>
    );
  } else {
    body = (
      <>
        {mode === "share" ? (
          <Text style={styles.text}>This makes a copy. Remove names, hosts and anything only this client should see.</Text>
        ) : null}
        {mode === "add" ? (
          <Segments
            styles={styles}
            label="Kind"
            options={KINDS}
            value={state.form.kind}
            disabled={busy}
            onChange={(kind) => change({ form: { ...state.form, kind } })}
          />
        ) : null}
        <EntryFields
          styles={styles}
          theme={theme}
          form={state.form}
          disabled={busy}
          onChange={(patch) => dialogs.update(key, (last) => ({ ...last, form: { ...last.form, ...patch } }))}
        />
        {mode === "edit" ? (
          <EraseSwitch
            styles={styles}
            hint="Removes earlier versions from the history. You can't undo this edit."
            value={state.erase}
            disabled={busy}
            onChange={(erase) => change({ erase })}
          />
        ) : null}
        <Problem styles={styles}>{state.problem}</Problem>
        {state.current ? (
          <>
            <CurrentEntry styles={styles} groupId={group.id} item={state.current} />
            <View style={styles.buttons}>
              <DialogButton {...button} label="Load the current text" onPress={() => dialogs.update(key, loadCurrent)} />
            </View>
          </>
        ) : null}
        <View style={styles.buttons}>
          <DialogButton
            styles={styles}
            look="main"
            label={busy ? "Checking…" : "Review"}
            disabled={busy || !canReview(state.form)}
            busy={busy}
            onPress={() => void check()}
          />
          <DialogButton styles={styles} label="Cancel" onPress={closeThis} />
        </View>
      </>
    );
  }

  return (
    // Closing always works, also during a save: a sheet dragged down on a phone can't be held open.
    <Modal title={titleOf(target)} open={open} onOpenChange={(next) => (next ? undefined : closeThis())}>
      <Modal.Content contentContainerStyle={styles.content}>{body}</Modal.Content>
    </Modal>
  );
}
