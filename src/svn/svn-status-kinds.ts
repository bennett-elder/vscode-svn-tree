import * as nodePath from "node:path";
import type { SvnNodeKind, SvnStatusEntry } from "./svn-types";

/** Kind of a path on disk, or undefined if it does not exist. */
export type StatKind = (absolutePath: string) => Promise<SvnNodeKind | undefined>;

function needsKind(entry: SvnStatusEntry): boolean {
    if (entry.kind !== "unknown") {
        return false;
    }

    // Only entries that can be shown as local changes; `svn status --verbose`
    // lists every versioned path, and stat-ing all of them would be wasteful.
    const unchanged =
        (entry.wcStatus === "normal" || entry.wcStatus === "none") &&
        entry.propStatus !== "modified" &&
        entry.propStatus !== "conflicted";

    return !unchanged && entry.wcStatus !== "external" && entry.wcStatus !== "ignored";
}

/**
 * `svn status --xml` never reports whether an entry is a file or a directory,
 * so the parser leaves kind as "unknown". Fill it in for changed entries:
 * - an entry with other entries beneath it is a directory (this covers
 *   deleted and missing directories, which no longer exist on disk);
 * - otherwise ask the filesystem;
 * - an entry gone from disk with nothing beneath it is a file. The one miss
 *   is an empty directory that was svn-deleted, which stays a "file" as before.
 */
export async function resolveStatusKinds(
    entries: readonly SvnStatusEntry[],
    statKind: StatKind
): Promise<SvnStatusEntry[]> {
    const paths = entries.map((entry) => entry.absolutePath);
    const hasChildEntries = (absolutePath: string): boolean => {
        const prefix = absolutePath.endsWith(nodePath.sep)
            ? absolutePath
            : absolutePath + nodePath.sep;
        return paths.some((candidate) => candidate.startsWith(prefix));
    };

    return Promise.all(
        entries.map(async (entry): Promise<SvnStatusEntry> => {
            if (!needsKind(entry)) {
                return entry;
            }

            const goneFromDisk = entry.wcStatus === "deleted" || entry.wcStatus === "missing";
            if (goneFromDisk && hasChildEntries(entry.absolutePath)) {
                return { ...entry, kind: "dir" };
            }

            const kind = (await statKind(entry.absolutePath)) ?? (goneFromDisk ? "file" : undefined);
            return kind ? { ...entry, kind } : entry;
        })
    );
}
