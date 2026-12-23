// Opening the Memory panel and the Groups screen, on apps with the workspace layout (Paseo 0.19.0
// and newer) and on older ones that only have openPanel.
import assert from "node:assert/strict";
import { root } from "./env";
import { finish, step } from "./steps";

const host = await import(root + "/client/host.ts");

const problems: string[] = [];
console.error = (...args: any[]) => void problems.push(args.map(String).join(" "));

let calls: unknown[] = [];
const layoutFor = (workspaceId: string, fail?: Error) => ({
  workspaceId,
  open: (target: unknown, options?: unknown) => {
    if (fail) throw fail;
    calls.push(["layout.open", workspaceId, target, options]);
    return { tabId: "tab1", paneId: "pane1" };
  },
});
const oldClient = () => ({
  openSettings: (id: string) => void calls.push(["openSettings", id]),
  openPanel: (id: string, options: unknown) => void calls.push(["openPanel", id, options]),
});
const newClient = (fail?: Error) => ({ ...oldClient(), workspaceLayout: (workspaceId: string) => layoutFor(workspaceId, fail) });
const navigation = { openWorkspace: (input: unknown) => void calls.push(["openWorkspace", input]) };
const using = (client: any, task: () => void) => {
  calls = [];
  const forget = host.keepClient(client);
  try {
    task();
  } finally {
    forget();
  }
};

await step("the command uses the workspace's layout when the app has one", () => {
  calls = [];
  host.openMemoryFromCommand({
    workspaceLayout: layoutFor("ws1"),
    openPanel: (id: string) => void calls.push(["openPanel", id]),
  });
  assert.deepEqual(calls, [["layout.open", "ws1", { panelId: "memory" }, undefined]], "and not the deprecated openPanel");
});

await step("the command falls back to openPanel on an older app", () => {
  calls = [];
  host.openMemoryFromCommand({ openPanel: (id: string, options?: unknown) => void calls.push(["openPanel", id, options]) });
  assert.deepEqual(calls, [["openPanel", "memory", undefined]]);
  // Something that isn't a layout is not used as one.
  for (const workspaceLayout of [undefined, null, {}, { open: "no" }]) {
    calls = [];
    host.openMemoryFromCommand({ workspaceLayout, openPanel: (id: string) => void calls.push(["openPanel", id]) });
    assert.deepEqual(calls, [["openPanel", "memory"]]);
  }
});

const notReady = () => Object.assign(new Error("The workspace is not available on this client."), { name: "PluginWorkspaceUnavailableError" });

await step("a command that can't open the panel fails loudly, as before", () => {
  const broken = new Error("the panel isn't registered");
  assert.throws(() => host.openMemoryFromCommand({ workspaceLayout: layoutFor("ws1", broken), openPanel: () => assert.fail("no second try") }), /isn't registered/);
});

await step("while the app is still loading its layouts, the command uses openPanel, which waits for them", () => {
  calls = [];
  host.openMemoryFromCommand({ workspaceLayout: layoutFor("ws1", notReady()), openPanel: (id: string) => void calls.push(["openPanel", id]) });
  assert.deepEqual(calls, [["openPanel", "memory"]]);
  // And so does opening it in another workspace. openPanel goes there by itself.
  using(newClient(notReady()), () => {
    assert.equal(host.openMemoryPanel("ws2", navigation), true);
    assert.deepEqual(calls, [["openPanel", "memory", { workspaceId: "ws2" }]]);
  });
});

await step("opening the panel in another workspace arranges it, then goes there", () => {
  using(newClient(), () => {
    assert.equal(host.openMemoryPanel("ws2", navigation), true);
    assert.deepEqual(calls, [["layout.open", "ws2", { panelId: "memory" }, undefined], ["openWorkspace", { workspaceId: "ws2" }]]);
  });
  using(newClient(), () => {
    assert.equal(host.openMemoryPanel("ws2"), true, "without navigation the tab is only arranged");
    assert.deepEqual(calls, [["layout.open", "ws2", { panelId: "memory" }, undefined]]);
  });
});

await step("an older app opens the panel with openPanel, which goes to the workspace itself", () => {
  using(oldClient(), () => {
    assert.equal(host.openMemoryPanel("ws2", navigation), true);
    assert.deepEqual(calls, [["openPanel", "memory", { workspaceId: "ws2" }]]);
  });
});

await step("a failure to open is reported, and the user stays where they are", () => {
  problems.length = 0;
  using(newClient(new Error("the panel isn't registered")), () => {
    assert.equal(host.openMemoryPanel("ws_gone", navigation), false);
    assert.deepEqual(calls, [], "no navigation, and no second try with openPanel");
  });
  assert.equal(problems.length, 1);
  calls = [];
  assert.equal(host.openMemoryPanel("ws2", navigation), false, "nothing to open with after the plugin is unloaded");
  assert.deepEqual(calls, []);
});

await step("the Command Center gets Open memory and Open memory groups", async () => {
  const items: any[] = [];
  let removed = 0;
  const removers = host.addCommands({ addCommandCenterItem: (item: any) => { items.push(item); return () => void (removed += 1); } });
  assert.deepEqual(items.map((item) => [item.id, item.context]), [["open-project-memory", "workspace"], ["open-memory-groups", "global"]]);

  calls = [];
  await items[0].onSelect({ context: "workspace", workspaceLayout: layoutFor("ws1"), openPanel: () => assert.fail("deprecated") });
  assert.deepEqual(calls, [["layout.open", "ws1", { panelId: "memory" }, undefined]]);

  using(oldClient(), () => {
    items[1].onSelect({ context: "global" });
    assert.deepEqual(calls, [["openSettings", "groups"]], "the same screen as the panel's Groups link");
  });
  removers.forEach((remove: () => void) => remove());
  assert.equal(removed, 2);
});

const { makeShortcutWatcher } = await import(root + "/server/shortcut.ts");
const Icon = () => null;

await step("the Groups icon is only shown while the setting is on", () => {
  let onEvent = (_event: { shown: boolean }) => {};
  let stopped = 0;
  let icons: any[] = [];
  let removed = 0;
  const client: any = {
    ...oldClient(),
    subscribe: (contract: any, input: unknown, handler: any) => {
      calls.push(["subscribe", contract.name, input]);
      onEvent = handler;
      return () => void (stopped += 1);
    },
    addSidebarFooterIcon: (item: any) => {
      icons.push(item);
      return () => void (removed += 1);
    },
  };
  calls = [];
  const stop = host.showGroupsIconWhenSet(client, Icon);
  assert.deepEqual(calls, [["subscribe", "settings.groups-shortcut", {}]]);
  assert.equal(host.canShowGroupsIcon(), true);
  assert.equal(icons.length, 0, "nothing until the setting is known");
  onEvent({ shown: false });
  assert.equal(icons.length, 0, "off by default");
  onEvent({ shown: true });
  onEvent({ shown: true });
  assert.deepEqual(icons.map((item) => [item.id, item.title, item.Component]), [["groups", "Memory groups", Icon]], "one icon, however often it's told");
  onEvent({ shown: false });
  assert.equal(removed, 1, "turned off: the icon is taken out, so it keeps no place in the footer");
  onEvent({ shown: false });
  assert.equal(removed, 1);
  onEvent({ shown: true });
  assert.equal(icons.length, 2);
  stop();
  assert.deepEqual([stopped, removed], [1, 2], "unloading the plugin stops watching and removes the icon");
  assert.equal(host.canShowGroupsIcon(), false);
  onEvent({ shown: true });
  assert.equal(icons.length, 2, "a late event adds nothing");
});

await step("an app without footer icons gets no icon, and isn't asked about the setting", () => {
  problems.length = 0;
  let asked = 0;
  const subscribe = () => {
    asked += 1;
    return () => {};
  };
  for (const client of [oldClient(), { ...oldClient(), addSidebarFooterIcon: "no" }] as any[]) {
    const stop = host.showGroupsIconWhenSet({ ...client, subscribe }, Icon);
    assert.equal(host.canShowGroupsIcon(), false, "so the settings don't offer it");
    stop();
  }
  // The app has the footer, but not the component to draw the icon with.
  const stop = host.showGroupsIconWhenSet({ ...oldClient(), subscribe, addSidebarFooterIcon: () => assert.fail("no icon") } as any, null);
  assert.equal(host.canShowGroupsIcon(), false);
  stop();
  assert.deepEqual([asked, problems], [0, []]);
  // A subscription that fails doesn't break the rest of the plugin.
  problems.length = 0;
  const broken: any = { ...oldClient(), subscribe: () => { throw new Error("not connected"); }, addSidebarFooterIcon: () => assert.fail("no icon") };
  host.showGroupsIconWhenSet(broken, Icon)();
  assert.equal(problems.length, 1);
});

await step("the server sends the sidebar setting on subscribe and after each change", async () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const ready = (groupsShortcut: unknown) => ({ status: "ready", revision: "1", values: { groupsShortcut } });
  const watch = async (read: () => Promise<any>) => {
    const events: boolean[] = [];
    let listener = (_state: any) => {};
    let unsubscribed = 0;
    const settings: any = { read, subscribe: (next: any) => { listener = next; return () => void (unsubscribed += 1); } };
    const closing = new AbortController();
    makeShortcutWatcher(settings)({}, { push: async (event: { shown: boolean }) => void events.push(event.shown), signal: closing.signal });
    await tick();
    return { events, change: (state: any) => listener(state), close: () => closing.abort(), unsubscribed: () => unsubscribed };
  };

  const on = await watch(async () => ready(true));
  assert.deepEqual(on.events, [true]);
  on.change(ready(false));
  on.change(ready(true));
  on.change({ status: "invalid", revision: "2", error: "x" });
  await tick();
  assert.deepEqual(on.events, [true, false, true], "an unreadable change says nothing new");
  on.close();
  assert.equal(on.unsubscribed(), 1);

  assert.deepEqual((await watch(async () => ready(false))).events, [false]);
  assert.deepEqual((await watch(async () => ready(undefined))).events, [false], "settings saved before the option existed");
  assert.deepEqual((await watch(async () => ({ status: "invalid", revision: "1", error: "x" }))).events, [false], "unreadable settings count as off");
  problems.length = 0;
  // The app can still show the icon from before a reconnect, so a read that fails says "off" too.
  assert.deepEqual((await watch(async () => { throw new Error("no settings"); })).events, [false]);
  assert.equal(problems.length, 1);
  let fail = (_error: Error) => {};
  const failing = await watch(() => new Promise((_resolve, reject) => { fail = reject; }));
  failing.change(ready(true));
  fail(new Error("no settings"));
  await tick();
  assert.deepEqual(failing.events, [true], "but not over a change that came in meanwhile");

  // An update that can't be read doesn't stand in for the first answer.
  let first = (_state: any) => {};
  const unreadable = await watch(() => new Promise((resolve) => { first = resolve; }));
  unreadable.change({ status: "invalid", revision: "2", error: "x" });
  first(ready(true));
  await tick();
  assert.deepEqual(unreadable.events, [true]);

  // A change that comes in while the first read is still running wins over that read.
  let answer = (_state: any) => {};
  const slow = await watch(() => new Promise((resolve) => { answer = resolve; }));
  slow.change(ready(true));
  answer(ready(false));
  await tick();
  assert.deepEqual(slow.events, [true]);
});

finish("Host");
