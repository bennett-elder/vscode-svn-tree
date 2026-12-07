import * as nodePath from "node:path";
import type { SvnNodeKind, SvnStatusEntry } from "./svn-types";

/**
 * svn's built-in global-ignores, used when the user's config does not set one
 * (taken from svn 1.15's libsvn). Personal config is deliberately not read: on
 * Windows svn merges registry and config-file sources, which is fragile to mimic.
 */
export const SVN_DEFAULT_GLOBAL_IGNORES: readonly string[] = (
    "*.o *.lo *.la *.al .libs *.so *.so.[0-9]* *.a *.pyc *.pyo __pycache__ " +
    "*.rej *~ #*# .#* .*.swp .DS_Store [Tt]humbs.db"
).split(" ");

/** Most unversioned entries listed per refresh, across all unversioned folders. */
export const UNVERSIONED_CONTENTS_LIMIT = 1000;

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/**
 * Converts an svn ignore pattern to a RegExp the way svn matches it
 * (apr_fnmatch with no flags): against a single name, case-sensitive,
 * "*" and "?" also match a leading dot, "[...]" classes with "!" or "^"
 * negation, and "\" escaping the next character.
 */
export function ignorePatternToRegExp(pattern: string): RegExp {
    let source = "";
    for (let index = 0; index < pattern.length; index += 1) {
        const char = pattern[index];

        if (char === "*") {
            source += "[\\s\\S]*";
        } else if (char === "?") {
            source += "[\\s\\S]";
        } else if (char === "\\" && index + 1 < pattern.length) {
            index += 1;
            source += escapeRegExp(pattern[index]);
        } else if (char === "[") {
            const close = pattern.indexOf("]", index + 2);
            if (close === -1) {
                source += "\\[";
                continue;
            }

            let body = pattern.slice(index + 1, close);
            let negate = false;
            if (body.startsWith("!") || body.startsWith("^")) {
                negate = true;
                body = body.slice(1);
            }
            const classBody = body.replace(/[\\\]^]/g, "\\$&");
            source += `[${negate ? "^" : ""}${classBody}]`;
            index = close;
        } else {
            source += escapeRegExp(char);
        }
    }

    return new RegExp(`^${source}$`);
}

export function createIgnoreMatcher(patterns: readonly string[]): (name: string) => boolean {
    const expressions = patterns.map(ignorePatternToRegExp);
    return (name) => expressions.some((expression) => expression.test(name));
}

export interface DirectoryEntry {
    readonly name: string;
    readonly kind: Exclude<SvnNodeKind, "unknown">;
}

export interface UnversionedContentsLookups {
    /** Entries of a directory on disk; symlinks are reported as files and not followed. */
    readonly readDirectory: (absolutePath: string) => Promise<DirectoryEntry[]>;
    /** Ignore patterns that apply inside an unversioned folder. */
    readonly ignorePatternsFor: (folder: SvnStatusEntry) => Promise<string[]>;
}

/**
 * `svn status` reports an unversioned folder as one entry and never looks
 * inside it. List what `svn add` would add, so the contents can be shown under
 * the folder: every file and subfolder, skipping names matched by the ignore
 * patterns (a matched folder hides everything in it) and any folder that is its
 * own working copy (has a .svn). Stops after `limit` entries in total and marks
 * the folders whose contents were cut short. Folder rows whose contents are
 * listed are dropped; listed entries carry `unversionedRoot`.
 */
export async function expandUnversionedFolders(
    rootPath: string,
    entries: readonly SvnStatusEntry[],
    lookups: UnversionedContentsLookups,
    limit = UNVERSIONED_CONTENTS_LIMIT
): Promise<SvnStatusEntry[]> {
    const folders = entries.filter(
        (entry) => entry.wcStatus === "unversioned" && entry.kind === "dir"
    );
    if (folders.length === 0) {
        return [...entries];
    }

    const added: SvnStatusEntry[] = [];
    const truncated = new Set<string>();
    const folderContents = new Map<string, "empty" | "all-ignored">();

    for (const folder of folders) {
        if (added.length >= limit) {
            truncated.add(folder.absolutePath);
            continue;
        }

        const isIgnored = createIgnoreMatcher(await lookups.ignorePatternsFor(folder));
        const queue = [folder.absolutePath];

        while (queue.length > 0) {
            const directory = queue.shift() as string;
            const children = await lookups.readDirectory(directory).catch(() => []);

            if (children.some((child) => child.name === ".svn")) {
                // A separate working copy, which `svn add` refuses: list nothing
                // inside it, and drop its own row if it was listed as a subfolder.
                // (If the unversioned folder itself is one, it stays a single row.)
                const listedIndex = added.findIndex((entry) => entry.absolutePath === directory);
                if (listedIndex !== -1) {
                    added.splice(listedIndex, 1);
                }
                continue;
            }

            const visible = children
                .filter((child) => !isIgnored(child.name))
                .sort((left, right) => left.name.localeCompare(right.name));
            if (visible.length === 0) {
                folderContents.set(directory, children.length === 0 ? "empty" : "all-ignored");
            }

            for (const child of visible) {
                if (added.length >= limit) {
                    truncated.add(folder.absolutePath);
                    queue.length = 0;
                    break;
                }

                const absolutePath = nodePath.join(directory, child.name);
                added.push({
                    absolutePath,
                    relativePath: nodePath.relative(rootPath, absolutePath),
                    kind: child.kind,
                    wcStatus: "unversioned",
                    unversionedRoot: folder.absolutePath,
                });

                if (child.kind === "dir") {
                    queue.push(absolutePath);
                }
            }
        }
    }

    // A folder row is redundant once its contents are listed: the paths show
    // where they live, and tree view draws the folder from them. Keep a row only
    // when nothing else represents the folder (empty, or everything in it is
    // ignored) or to carry the "cut short" tooltip.
    const hasListedContents = new Set<string>();
    for (const entry of added) {
        let parent = nodePath.dirname(entry.absolutePath);
        while (!hasListedContents.has(parent)) {
            hasListedContents.add(parent);
            if (parent === entry.unversionedRoot || nodePath.dirname(parent) === parent) {
                break;
            }
            parent = nodePath.dirname(parent);
        }
    }
    const isRedundantFolderRow = (entry: SvnStatusEntry) =>
        entry.wcStatus === "unversioned" &&
        entry.kind === "dir" &&
        hasListedContents.has(entry.absolutePath) &&
        !truncated.has(entry.absolutePath);

    const annotate = (entry: SvnStatusEntry): SvnStatusEntry => {
        const contents = folderContents.get(entry.absolutePath);
        const isTruncated = truncated.has(entry.absolutePath);
        if (!contents && !isTruncated) {
            return entry;
        }
        return {
            ...entry,
            ...(contents ? { unversionedFolderContents: contents } : {}),
            ...(isTruncated ? { unversionedContentsTruncated: true } : {}),
        };
    };

    return [...entries, ...added]
        .filter((entry) => !isRedundantFolderRow(entry))
        .map(annotate);
}
