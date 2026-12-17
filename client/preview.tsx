import { type PluginWorkspacePanelProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { type MemoryPreview, previewRpc } from "../shared/memory";
import { BLOCK_REASONS, SESSION_STATES, errorMessage, formatBytes, formatSize, utf8Bytes } from "./format";
import type { Styles } from "./memory-panel";
import { memoryQueryKey } from "./query";

type Theme = PluginWorkspacePanelProps["theme"];

const REFETCH_MS = 30_000;

function usePreviewStyles(theme: Theme, pad: number) {
  return useMemo(
    () => ({
      text: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17, paddingHorizontal: pad, paddingVertical: 4 },
      box: {
        marginHorizontal: pad,
        marginTop: 4,
        padding: 10,
        gap: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      code: { color: theme.colors.foreground, fontSize: 12, lineHeight: 17, fontFamily: "monospace" },
      row: { flexDirection: "row" as const, alignItems: "flex-start" as const, gap: 12, paddingHorizontal: pad, paddingVertical: 4 },
      // minWidth lets a long id or title wrap instead of pushing the size off the screen.
      rowBody: { flex: 1, minWidth: 0 },
      total: { marginTop: 4, borderTopWidth: 1, borderTopColor: theme.colors.border },
      retry: { flexDirection: "row" as const, paddingHorizontal: pad, paddingTop: 4 },
    }),
    [theme, pad],
  );
}

type PreviewStyles = ReturnType<typeof usePreviewStyles>;

interface Shared {
  theme: Theme;
  styles: Styles;
  own: PreviewStyles;
}

function Title({ styles, children }: { styles: Styles; children: string }) {
  return (
    <Text style={styles.sectionTitle} accessibilityRole="header">
      {children}
    </Text>
  );
}

/** Text exactly as agents get it, with its size. */
function TextBox({ styles, own, text }: Omit<Shared, "theme"> & { text: string }) {
  return (
    <View style={own.box}>
      <Text style={styles.meta}>{formatSize(utf8Bytes(text))}</Text>
      <Text style={own.code} selectable>
        {text}
      </Text>
    </View>
  );
}

function EntrySizes({ styles, own, preview }: Omit<Shared, "theme"> & { preview: MemoryPreview }) {
  const total = preview.entries.reduce((sum, entry) => sum + entry.bytes, preview.fixedBytes);
  return (
    <>
      <Title styles={styles}>Why each entry is there</Title>
      {preview.entries.map((entry) => (
        <View key={`${entry.kind}-${entry.id}`} style={own.row}>
          <View style={own.rowBody}>
            <Text style={styles.entryId} selectable>
              {entry.id}
            </Text>
            <Text style={styles.meta}>{BLOCK_REASONS[entry.reason]}</Text>
          </View>
          <Text style={styles.meta}>{formatBytes(entry.bytes)}</Text>
        </View>
      ))}
      <View style={own.row}>
        <Text style={[styles.entryText, own.rowBody]}>Fixed text</Text>
        <Text style={styles.meta}>{formatBytes(preview.fixedBytes)}</Text>
      </View>
      <View style={[own.row, own.total]}>
        <Text style={[styles.entryTitle, own.rowBody]}>Total</Text>
        <Text style={styles.entryTitle}>
          {formatBytes(total)} ({formatSize(total)})
        </Text>
      </View>
    </>
  );
}

function LeftOut({ styles, own, entries }: Omit<Shared, "theme"> & { entries: MemoryPreview["leftOut"] }) {
  return (
    <>
      <Title styles={styles}>Left out for space</Title>
      {entries.length === 0 ? <Text style={own.text}>Nothing.</Text> : null}
      {entries.map((entry) => (
        <View key={`${entry.kind}-${entry.id}`} style={own.row}>
          <Text style={[styles.entryId, own.rowBody]} selectable>
            {entry.id}
          </Text>
          <Text style={styles.meta}>{entry.kind}</Text>
        </View>
      ))}
    </>
  );
}

function ToolsText({ theme, styles, own, text }: Shared & { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Title styles={styles}>Agents that only get the tools</Title>
      <Text style={own.text}>
        Some agents, like GitHub Copilot, ignore added instructions. They see nothing until they call the read tool, which
        returns this:
      </Text>
      <Pressable
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={open ? "Hide what the read tool returns" : "Show what the read tool returns"}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => setOpen((v) => !v)}
        style={styles.toggle}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
        <Text style={styles.meta}>{open ? "Hide text" : "Show text"}</Text>
      </Pressable>
      {open ? <TextBox styles={styles} own={own} text={text} /> : null}
    </>
  );
}

function OpenSessions({ styles, own, sessions }: Omit<Shared, "theme"> & { sessions: MemoryPreview["sessions"] }) {
  return (
    <>
      <Title styles={styles}>Open sessions</Title>
      {sessions === null ? <Text style={own.text}>Could not list open sessions.</Text> : null}
      {sessions?.length === 0 ? <Text style={own.text}>No open sessions.</Text> : null}
      {sessions?.map((session) => (
        <View key={session.agentId} style={own.row}>
          <View style={own.rowBody}>
            <Text style={styles.entryText}>{session.title || "Untitled"}</Text>
            <Text style={styles.meta}>
              {session.provider} · {SESSION_STATES[session.state]}
            </Text>
          </View>
        </View>
      ))}
      <Text style={own.text}>Background agents aren't listed.</Text>
      {sessions?.some((session) => session.state === "unknown") ? (
        <Text style={own.text}>After a plugin restart, the version is unknown until the session is reopened.</Text>
      ) : null}
    </>
  );
}

function PreviewContent({ theme, styles, own, preview }: Shared & { preview: MemoryPreview }) {
  if (preview.leftOutByRollout) {
    return <Text style={styles.notice}>Agents in this project get no memory, because rollout.json leaves it out.</Text>;
  }
  const shared = { styles, own };
  return (
    <ScrollView contentContainerStyle={styles.content}>
      {preview.prompt.length > 0 ? (
        <>
          <Text style={styles.notice}>A new session in this project gets this text:</Text>
          {preview.prompt.map((text, index) => (
            <TextBox key={index} {...shared} text={text} />
          ))}
          <EntrySizes {...shared} preview={preview} />
          {/* With a load error every project entry is missing, so "Nothing." would be wrong. */}
          {preview.loadError === null || preview.leftOut.length > 0 ? <LeftOut {...shared} entries={preview.leftOut} /> : null}
          <ToolsText {...shared} theme={theme} text={preview.toolsText} />
        </>
      ) : (
        <Text style={[styles.notice, { color: theme.colors.statusDanger }]} selectable>
          Memory couldn't be loaded, so agents get nothing: {preview.loadError}
        </Text>
      )}
      <OpenSessions {...shared} sessions={preview.sessions} />
    </ScrollView>
  );
}

/** The "What agents see" tab. It loads while it's mounted, so only when the tab is open. */
export function Preview({ workspaceId, theme, styles }: { workspaceId: string; theme: Theme; styles: Styles }) {
  const own = usePreviewStyles(theme, styles.pad);
  const getPreview = useRpc(previewRpc);
  const query = useQuery({
    // Under the panel's key, so a refresh of the panel covers the preview too.
    queryKey: [...memoryQueryKey(workspaceId), "preview"],
    queryFn: () => getPreview({ workspaceId }),
    refetchOnMount: "always",
    // Opening or closing an agent sends no event.
    refetchInterval: REFETCH_MS,
  });

  return (
    <>
      {query.isError ? (
        <View>
          <Text style={[own.text, styles.danger]} selectable>
            Could not load the preview: {errorMessage(query.error, "unknown error")}
          </Text>
          <View style={own.retry}>
            <Pressable
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Try loading the preview again"
              accessibilityState={{ disabled: query.isFetching }}
              disabled={query.isFetching}
              onPress={() => void query.refetch()}
              style={[styles.button, query.isFetching ? { opacity: 0.5 } : null]}
            >
              <Icon name="RefreshCw" size={12} color={theme.colors.foreground} />
              <Text style={styles.buttonText}>Try again</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      {query.data ? (
        <PreviewContent theme={theme} styles={styles} own={own} preview={query.data} />
      ) : query.isError ? null : (
        <Loading />
      )}
    </>
  );
}
