export type SvnNodeKind = "dir" | "file" | "unknown";

export type SvnWorkingCopyStatus =
    | "added"
    | "conflicted"
    | "deleted"
    | "external"
    | "ignored"
    | "incomplete"
    | "missing"
    | "modified"
    | "normal"
    | "none"
    | "obstructed"
    | "replaced"
    | "unversioned";

export type SvnPropertyStatus = "conflicted" | "modified" | "none" | "normal";

export type SvnRepositoryStatus = "added" | "deleted" | "modified" | "none" | "replaced";
export type SvnDepth = "empty" | "files" | "immediates" | "infinity" | "exclude";
export type SvnCheckoutDepth = Exclude<SvnDepth, "exclude">;
export type SvnConflictAcceptOption =
    | "working"
    | "base"
    | "mine-conflict"
    | "theirs-conflict"
    | "mine-full"
    | "theirs-full"
    | "postpone";

export interface SvnUpdateOptions {
    revision?: string;
    depth?: SvnDepth;
    setDepth?: boolean;
    accept?: SvnConflictAcceptOption;
}

export interface SvnCheckoutOptions {
    depth?: SvnCheckoutDepth;
}

export interface SvnWorkingCopyInfo {
    rootPath: string;
    workingCopyRoot: string;
    url: string;
    repositoryRoot: string;
    repositoryRelativePath: string;
    revision?: string;
}

export interface SvnNodeInfo {
    absolutePath: string;
    kind: SvnNodeKind;
    url: string;
    repositoryRoot: string;
    repositoryRelativePath: string;
    workingCopyRoot?: string;
    revision?: string;
    committedRevision?: string;
    author?: string;
    date?: string;
    lockOwner?: string;
    lockComment?: string;
    lockCreated?: string;
}

export interface SvnStatusEntry {
    absolutePath: string;
    relativePath: string;
    kind: SvnNodeKind;
    wcStatus: SvnWorkingCopyStatus;
    /** Status of the node's properties (svn status "props" attribute). */
    propStatus?: SvnPropertyStatus;
    /** On an unversioned folder: its contents hit the listing limit and are cut short. */
    unversionedContentsTruncated?: boolean;
    /**
     * On an entry listed from inside an unversioned folder: that folder's path
     * (the one `svn status` reported). Whole-folder actions use it.
     */
    unversionedRoot?: string;
    /**
     * On an unversioned folder kept as a row because nothing inside it is
     * listed: whether it is empty or everything in it matches an ignore pattern.
     */
    unversionedFolderContents?: "empty" | "all-ignored";
    changelist?: string;
    conflictArtifact?: boolean;
    reposStatus?: SvnRepositoryStatus;
    revision?: string;
    committedRevision?: string;
    author?: string;
    date?: string;
}

export interface SvnPropertyEntry {
    name: string;
    value: string;
}

export interface SvnRepositoryListEntry {
    name: string;
    kind: SvnNodeKind;
    size?: number;
    revision?: string;
    author?: string;
    date?: string;
}

export interface SvnLogPathChange {
    action: "A" | "D" | "M" | "R";
    kind: SvnNodeKind;
    path: string;
    copyfromPath?: string;
    copyfromRevision?: string;
    textMods?: string;
    propMods?: string;
}

export interface SvnLogEntry {
    revision: number;
    author: string;
    date: string;
    message: string;
    changes: SvnLogPathChange[];
    incoming?: boolean;
}

export interface SvnHistoryFilters {
    author?: string;
    message?: string;
    changedPath?: string;
    dateFrom?: string;
    dateTo?: string;
}

export interface SvnLogPage {
    entries: SvnLogEntry[];
    hasMore: boolean;
    currentRevision?: number;
    nextBeforeRevision?: number;
}
