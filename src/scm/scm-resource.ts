import * as nodePath from "node:path";
import * as vscode from "vscode";
import { getI18n } from "../vscode-i18n";
import type { SvnRepository } from "./svn-repository";
import type { SvnStatusEntry } from "../svn/svn-types";
import { getEffectiveWcStatus, hasPropertyChanges } from "./svn-repository-status-utils";

/**
 * A folder has no text to compare. Unless its properties changed (which opens
 * a property diff), clicking it should do nothing rather than error.
 */
function hasNothingToCompare(status: SvnStatusEntry): boolean {
    return status.kind === "dir" && !hasPropertyChanges(status);
}

export type ScmResourceKind = "change" | "remote-change";

/**
 * Context values of unversioned rows. "svn-unversioned-nested" marks entries
 * listed from inside an unversioned folder: they support add/delete/rename but
 * not ignore, since their parent folder cannot hold svn:ignore.
 */
export const UNVERSIONED_CONTEXT_VALUES = ["svn-unversioned", "svn-unversioned-nested"] as const;

export function isUnversionedContextValue(contextValue: string | undefined): boolean {
    return (UNVERSIONED_CONTEXT_VALUES as readonly string[]).includes(contextValue ?? "");
}

function toColor(
    kind: ScmResourceKind,
    status: string | undefined,
    conflictArtifact: boolean | undefined
): vscode.ThemeColor {
    if (conflictArtifact) {
        return new vscode.ThemeColor("gitDecoration.conflictingResourceForeground");
    }

    if (status === "added" || status === "unversioned") {
        return new vscode.ThemeColor("gitDecoration.addedResourceForeground");
    }

    if (status === "deleted" || status === "missing") {
        return new vscode.ThemeColor("gitDecoration.deletedResourceForeground");
    }

    if (status === "conflicted") {
        return new vscode.ThemeColor("gitDecoration.conflictingResourceForeground");
    }

    if (kind === "remote-change") {
        return new vscode.ThemeColor("gitDecoration.submoduleResourceForeground");
    }

    return new vscode.ThemeColor("gitDecoration.modifiedResourceForeground");
}

function toIcon(
    kind: ScmResourceKind,
    status: string | undefined,
    conflictArtifact: boolean | undefined,
    isDirectory = false
): vscode.ThemeIcon {
    if (conflictArtifact) {
        return new vscode.ThemeIcon(
            "warning",
            toColor(kind, status, conflictArtifact)
        );
    }

    // The row's left icon always comes from the file icon theme, which draws
    // every change as a file. Mark folders here instead, in the status color.
    if (isDirectory && status !== "conflicted") {
        return new vscode.ThemeIcon("folder", toColor(kind, status, conflictArtifact));
    }

    if (status === "added" || status === "unversioned") {
        return new vscode.ThemeIcon("diff-added", toColor(kind, status, conflictArtifact));
    }

    if (status === "deleted" || status === "missing") {
        return new vscode.ThemeIcon("diff-removed", toColor(kind, status, conflictArtifact));
    }

    if (status === "conflicted") {
        return new vscode.ThemeIcon("warning", toColor(kind, status, conflictArtifact));
    }

    if (kind === "remote-change") {
        return new vscode.ThemeIcon("cloud-download", toColor(kind, status, conflictArtifact));
    }

    return new vscode.ThemeIcon("diff-modified", toColor(kind, status, conflictArtifact));
}

export class ScmResource implements vscode.SourceControlResourceState {
    public readonly resourceUri: vscode.Uri;
    public readonly command?: vscode.Command;
    public readonly decorations: vscode.SourceControlResourceDecorations;
    public readonly contextValue: string;

    public constructor(
        public readonly repository: SvnRepository,
        public readonly status: SvnStatusEntry,
        public readonly kind: ScmResourceKind
    ) {
        const i18n = getI18n();
        this.resourceUri = vscode.Uri.file(status.absolutePath);
        this.command =
            kind === "change" && hasNothingToCompare(status)
                ? undefined
                : {
                      command: "svn-tree.open-diff",
                      title: i18n.t("openDiff"),
                      arguments: [this],
                  };
        this.contextValue =
            kind === "remote-change"
                ? "svn-remote-change"
                : status.conflictArtifact
                  ? "svn-conflict-artifact"
                  : status.wcStatus === "conflicted"
                    ? "svn-conflict"
                    : status.wcStatus === "unversioned"
                      ? status.unversionedRoot
                          ? "svn-unversioned-nested"
                          : "svn-unversioned"
                      : "svn-change";
        this.decorations = {
            strikeThrough: status.wcStatus === "deleted" || status.reposStatus === "deleted",
            faded: status.wcStatus === "missing",
            tooltip: this.tooltip,
            iconPath: toIcon(
                kind,
                kind === "remote-change" ? status.reposStatus : getEffectiveWcStatus(status),
                status.conflictArtifact,
                status.kind === "dir"
            ),
        };
    }

    public get tooltip(): string {
        const i18n = getI18n();
        const segments = [
            this.status.conflictArtifact
                ? i18n.t("conflictArtifactLabel")
                : this.kind === "remote-change"
                ? i18n.t("incomingChange")
                : i18n.t("workingCopyChange"),
            this.status.relativePath,
            i18n.t("statusLabel", {
                status: i18n.formatSvnStatus(
                    this.kind === "remote-change"
                        ? this.status.reposStatus ?? "none"
                        : getEffectiveWcStatus(this.status)
                ),
            }),
        ];

        if (this.status.author) {
            segments.push(i18n.t("authorLabel", { author: this.status.author }));
        }

        if (this.status.committedRevision) {
            segments.push(
                i18n.t("committedRevisionLabel", {
                    revision: this.status.committedRevision,
                })
            );
        }

        if (this.kind === "change" && hasNothingToCompare(this.status)) {
            segments.push(i18n.t("folderNoDiffTooltip"));
        }

        if (this.status.unversionedFolderContents === "empty") {
            segments.push(i18n.t("emptyFolderTooltip"));
        } else if (this.status.unversionedFolderContents === "all-ignored") {
            segments.push(i18n.t("allContentsIgnoredTooltip"));
        }

        if (this.status.unversionedContentsTruncated) {
            segments.push(i18n.t("unversionedContentsTruncatedTooltip"));
        }

        if (this.status.unversionedRoot) {
            segments.push(
                i18n.t("insideUnversionedFolderTooltip", {
                    path: nodePath.relative(this.repository.rootPath, this.status.unversionedRoot),
                })
            );
        }

        if (this.status.changelist) {
            segments.push(
                i18n.t("changelistLabel", {
                    name: this.status.changelist,
                })
            );
        }

        return segments.join("\n");
    }

    public get label(): string {
        return nodePath.basename(this.status.absolutePath);
    }
}
