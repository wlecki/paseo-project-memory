import { GROUP_ID_MAX, GROUP_ID_MIN, type GroupCard, type GroupMemberRow, type GroupProject, type GroupUsage } from "../shared/groups";

/** "1 note", "14 notes". */
export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function unreadableText(path: string): string {
  return `The group list can't be read: ${path}. Fix or remove the file, then try again.`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "12 Jan 2027" for 2027-01-12. By hand because toLocaleDateString differs between clients. */
export function formatDay(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const month = match && MONTHS[Number(match[2]) - 1];
  return month ? `${Number(match[3])} ${month} ${match[1]}` : date;
}

export function usageLine({ since, newChats, opened, found }: GroupUsage): string {
  return `Since ${formatDay(since)}: ${plural(newChats, "new chat")} got the list, ${plural(opened, "note")} opened, ${found} found by search.`;
}

/** An id made from the group's name, or "" when the name has too few usable letters. */
export function suggestId(name: string): string {
  const slug = name
    .toLowerCase()
    // These don't split into a letter and an accent.
    .replace(/[łøđ]/g, (letter) => ({ ł: "l", ø: "o", đ: "d" })[letter]!)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let id = slug;
  if (slug.length > GROUP_ID_MAX) {
    const cut = slug.slice(0, GROUP_ID_MAX);
    const dash = cut.lastIndexOf("-");
    // Whole words, unless that drops more than half.
    id = slug[GROUP_ID_MAX] !== "-" && dash > GROUP_ID_MAX / 2 ? cut.slice(0, dash) : cut.replace(/-$/, "");
  }
  return id.length < GROUP_ID_MIN ? "" : id;
}

// Cards

/**
 * How many projects a group has, the same number as in the panel: without unclear ones, whose agents
 * get no notes, and with the ones Paseo doesn't have any more.
 */
function projectCount(card: GroupCard): number {
  return card.members.filter((member) => member.status !== "unclear").length;
}

/** "4 projects, 14 notes", without the notes when they can't be loaded. */
export function countLine(card: GroupCard): string {
  const projects = plural(projectCount(card), "project");
  return card.entryCount === null ? projects : `${projects}, ${plural(card.entryCount, "note")}`;
}

export function deleteTitle(card: GroupCard): string {
  return `Delete ${card.name}?`;
}

export function deleteText(card: GroupCard): string {
  if (card.entryCount === 0) return "It has no notes. You can't undo it.";
  const notes = card.entryCount === null ? "all its notes" : `its ${plural(card.entryCount, "note")}`;
  const count = projectCount(card);
  const projects = count === 0 ? "" : count === 1 ? " for 1 project" : ` for all ${count} projects`;
  return `This deletes ${notes}${projects}. You can't undo it.`;
}

/** What's wrong with a group's projects, one line each. */
export function memberProblems(card: GroupCard, projects: readonly GroupProject[]): string[] {
  return card.members.flatMap((member) => {
    if (member.status === "missing") return [`${member.name}: not in Paseo any more`];
    if (member.status === "unclear") return [`${member.name}: ${unclearText(otherGroups(card, member, projects))}`];
    return [];
  });
}

function listNames(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function otherGroups(card: GroupCard, member: GroupMemberRow, projects: readonly GroupProject[]): string[] {
  const project =
    projects.find((item) => item.projectIds.some((id) => member.projectIds.includes(id))) ??
    projects.find((item) => item.key === member.key);
  return (project?.groups ?? []).filter((group) => group.id !== card.id).map((group) => group.name);
}

function unclearText(others: readonly string[]): string {
  return `also in ${listNames(others) || "another group"}, so its agents get no shared notes`;
}

// Editor

/**
 * Only what the user changed in the form. The rest comes from the latest list, so a change in another
 * window shows up here, and saving doesn't quietly take it back.
 */
export interface GroupEdits {
  /** Null until the user types in the field. */
  name: string | null;
  about: string | null;
  id: string | null;
  /** Ids of projects to add. Not keys: a project's key can change while the form is open. */
  joined: readonly string[];
  /** Ids of members to remove. */
  left: readonly string[];
}

export const NO_EDITS: GroupEdits = { name: null, about: null, id: null, joined: [], left: [] };

/** One row of the project list in the editor. */
export interface ProjectChoice {
  key: string;
  name: string;
  /** The name with the number of clones: "shop (2 copies)". */
  label: string;
  /** Second line: where it is, or why it can't be picked. */
  hint: string | null;
  status: GroupMemberRow["status"] | "other";
  checked: boolean;
  /** In another group, so it can't be added. */
  disabled: boolean;
  /** Set when the user picked it and it can't join any more. */
  problem: string | null;
  projectIds: readonly string[];
  rootPaths: readonly string[];
}

export function fieldValues(card: GroupCard | null, edits: GroupEdits): { name: string; about: string; id: string } {
  const name = edits.name ?? card?.name ?? "";
  return { name, about: edits.about ?? card?.about ?? "", id: card?.id ?? edits.id ?? suggestId(name) };
}

function hasAny(ids: readonly string[], { projectIds }: { projectIds: readonly string[] }): boolean {
  return projectIds.some((id) => ids.includes(id));
}

/** Members first, then the projects that could join. `card` is null for a new group. */
export function projectChoices(card: GroupCard | null, projects: readonly GroupProject[], edits: GroupEdits): ProjectChoice[] {
  const members = card?.members ?? [];
  const isMember = (project: GroupProject) =>
    project.groups.some((group) => group.id === card?.id) || members.some((member) => member.key === project.key);
  const others = projects.filter((project) => !isMember(project));
  const names = [...members, ...others].map((row) => row.name);
  const base = ({ key, name, rootPaths, projectIds }: GroupMemberRow | GroupProject) => ({
    key,
    name,
    label: rootPaths.length > 1 ? `${name} (${rootPaths.length} copies)` : name,
    projectIds,
    rootPaths,
  });
  const path = ({ name, rootPaths }: GroupMemberRow | GroupProject) =>
    names.filter((other) => other === name).length > 1 && rootPaths.length ? rootPaths.join(", ") : null;
  const hint = (...parts: Array<string | null>) => parts.filter(Boolean).join(". ") || null;
  return [
    ...members.map((member): ProjectChoice => {
      const checked = !hasAny(edits.left, member);
      let note: string | null = null;
      if (card && member.status === "unclear") {
        const groups = otherGroups(card, member, projects);
        if (checked) note = unclearText(groups).replace(/^a/, "A");
        // Without this group the other one counts again, and that isn't what "leaving" suggests.
        else if (groups.length === 1) note = `After you save, its agents see the notes of ${groups[0]}`;
      }
      return { ...base(member), hint: hint(path(member), note), status: member.status, checked, disabled: false, problem: null };
    }),
    ...others.map((project): ProjectChoice => {
      const checked = hasAny(edits.joined, project);
      const taken = project.groups.length ? listNames(project.groups.map((group) => group.name)) : null;
      return {
        ...base(project),
        hint: hint(path(project), taken && `In ${taken}`),
        status: "other",
        checked,
        // One the user already picked can still be unticked.
        disabled: taken !== null && !checked,
        problem: taken && checked ? `${project.name} is already in ${taken}. Remove it there first.` : null,
      };
    }),
  ];
}

/** Ticks or unticks a project. */
export function toggleProject(edits: GroupEdits, choice: Pick<ProjectChoice, "projectIds" | "status" | "checked">): GroupEdits {
  const cleared = dropProjects(edits, choice.projectIds);
  if (choice.status === "other") return choice.checked ? cleared : { ...cleared, joined: [...cleared.joined, ...choice.projectIds] };
  return choice.checked ? { ...cleared, left: [...cleared.left, ...choice.projectIds] } : cleared;
}

/** Forgets what the user changed about these projects. */
export function dropProjects(edits: GroupEdits, projectIds: readonly string[]): GroupEdits {
  const keep = (id: string) => !projectIds.includes(id);
  return { ...edits, joined: edits.joined.filter(keep), left: edits.left.filter(keep) };
}

/** The whole new member list, with missing and unclear members the user keeps. */
export function chosenIds(choices: readonly ProjectChoice[]): string[] {
  return choices.filter((choice) => choice.checked).flatMap((choice) => choice.projectIds);
}

function shownNames(shown: readonly ProjectChoice[], all: readonly ProjectChoice[]): string {
  const twice = ({ name }: ProjectChoice) => all.filter((choice) => choice.name === name).length > 1;
  return shown
    .map((choice) => (twice(choice) && choice.rootPaths.length ? `${choice.name} (${choice.rootPaths.join(", ")})` : choice.name))
    .join(", ");
}

/** "New in this group: blog. Its agents will see all 14 notes." Null when nobody joins. */
export function joiningText(joining: readonly ProjectChoice[], all: readonly ProjectChoice[], entryCount: number | null): string | null {
  if (!joining.length) return null;
  const notes =
    entryCount === null
      ? "all notes in the group"
      : entryCount === 0
        ? "every note you share here"
        : entryCount === 1
          ? "the 1 note in it"
          : `all ${entryCount} notes`;
  return `New in this group: ${shownNames(joining, all)}. ${joining.length === 1 ? "Its" : "Their"} agents will see ${notes}.`;
}

/** The lines above Save: who gets access, who loses it and what's in the way. */
export function changeLines(
  card: GroupCard | null,
  choices: readonly ProjectChoice[],
): { joining: string | null; leaving: string | null; problems: string[] } {
  const joining = choices.filter((choice) => choice.status === "other" && choice.checked && !choice.problem);
  // Agents of missing and unclear members have no access to lose.
  const leaving = choices.filter((choice) => choice.status === "active" && !choice.checked);
  return {
    joining: joiningText(joining, choices, card ? card.entryCount : 0),
    leaving: leaving.length
      ? `Leaving: ${shownNames(leaving, choices)}. ${leaving.length === 1 ? "Its" : "Their"} agents lose access now, but keep what they already read.`
      : null,
    problems: choices.flatMap((choice) => (choice.problem ? [choice.problem] : [])),
  };
}

/** Projects that can take the place of a missing member. */
export function reconnectTargets(choices: readonly ProjectChoice[]): ProjectChoice[] {
  return choices.filter((choice) => choice.status === "other" && !choice.disabled && !choice.problem);
}
