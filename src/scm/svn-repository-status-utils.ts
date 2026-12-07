import type { SvnStatusEntry, SvnWorkingCopyStatus } from "../svn/svn-types";
import { isConflictArtifactStatus } from "./conflict-artifact";

export interface PartitionedStatusEntries {
    readonly changeStatuses: SvnStatusEntry[];
    readonly conflictArtifactStatuses: SvnStatusEntry[];
    readonly unversionedStatuses: SvnStatusEntry[];
    readonly remoteStatuses: SvnStatusEntry[];
}

/** True when the node's properties differ from BASE (svn status column 2). */
export function hasPropertyChanges(status: Pick<SvnStatusEntry, "propStatus">): boolean {
    return status.propStatus === "modified" || status.propStatus === "conflicted";
}

/**
 * The status to show and act on. A node whose only change is to its
 * properties reports item="normal"; treat it as modified (or conflicted).
 */
export function getEffectiveWcStatus(
    status: Pick<SvnStatusEntry, "wcStatus" | "propStatus">
): SvnWorkingCopyStatus {
    if (status.wcStatus === "normal" && hasPropertyChanges(status)) {
        return status.propStatus === "conflicted" ? "conflicted" : "modified";
    }

    return status.wcStatus;
}

export function isLocalChange(status: SvnStatusEntry): boolean {
    const effectiveStatus = getEffectiveWcStatus(status);
    return (
        effectiveStatus !== "normal" &&
        effectiveStatus !== "none" &&
        effectiveStatus !== "unversioned" &&
        // An "external" entry is only the folder that holds an svn:externals
        // checkout; changes inside the external are reported as their own entries.
        effectiveStatus !== "external"
    );
}

export function isUnversionedChange(status: SvnStatusEntry): boolean {
    return status.wcStatus === "unversioned";
}

export function isConflictedChange(status: SvnStatusEntry): boolean {
    return status.wcStatus === "conflicted";
}

export function isRemoteChange(status: SvnStatusEntry): boolean {
    return !!status.reposStatus && status.reposStatus !== "none";
}

export function sortStatusesByRelativePath(
    statuses: readonly SvnStatusEntry[]
): SvnStatusEntry[] {
    return [...statuses].sort((left, right) =>
        left.relativePath.localeCompare(right.relativePath)
    );
}

export function partitionStatusEntries(
    statuses: readonly SvnStatusEntry[],
    includeRemote: boolean
): PartitionedStatusEntries {
    const conflictedPaths = new Set(
        statuses.filter(isConflictedChange).map((status) => status.absolutePath)
    );

    return {
        changeStatuses: sortStatusesByRelativePath(statuses.filter(isLocalChange)),
        conflictArtifactStatuses: sortStatusesByRelativePath(
            statuses.filter((status) => isConflictArtifactStatus(status, conflictedPaths))
        ),
        unversionedStatuses: sortStatusesByRelativePath(
            statuses.filter(
                (status) =>
                    isUnversionedChange(status) &&
                    !isConflictArtifactStatus(status, conflictedPaths)
            )
        ),
        remoteStatuses: includeRemote
            ? sortStatusesByRelativePath(statuses.filter(isRemoteChange))
            : [],
    };
}
