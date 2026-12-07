import assert from "node:assert/strict";
import * as nodePath from "node:path";
import test from "node:test";
import { buildCommitQuickPickItems } from "../scm/commit-utils";
import {
    getEffectiveWcStatus,
    hasPropertyChanges,
    isLocalChange,
    partitionStatusEntries,
} from "../scm/svn-repository-status-utils";
import { resolveStatusKinds } from "../svn/svn-status-kinds";
import type { SvnNodeKind, SvnStatusEntry } from "../svn/svn-types";
import { parseStatusXml } from "../svn/svn-xml-parser";

// Real `svn status --xml --verbose .` output from svn 1.15 for a working copy
// with: a folder external (vendor/shared) and a file external (util-link.txt);
// a property-only folder change (docs); an added folder (newdir); a deleted
// folder (olddir); an unversioned folder (scratch); a modified file (src/app.txt);
// and a modified file inside the external. Commit metadata is trimmed and path
// separators are written as "/" (svn prints "\" on Windows). Note that real
// output has no `kind` attribute on entries.
const REAL_STATUS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<status>
<target path=".">
<entry path="."><wc-status item="normal" revision="2" props="normal"></wc-status></entry>
<entry path="docs"><wc-status item="normal" revision="2" props="modified"></wc-status></entry>
<entry path="docs/guide.txt"><wc-status item="normal" revision="2" props="none"></wc-status></entry>
<entry path="newdir"><wc-status item="added" revision="-1" props="none"></wc-status></entry>
<entry path="newdir/b.txt"><wc-status item="added" revision="-1" props="none"></wc-status></entry>
<entry path="olddir"><wc-status item="deleted" revision="2" props="none"></wc-status></entry>
<entry path="olddir/a.txt"><wc-status item="deleted" revision="2" props="none"></wc-status></entry>
<entry path="readme.txt"><wc-status item="normal" revision="2" props="none"></wc-status></entry>
<entry path="scratch"><wc-status item="unversioned" props="none"></wc-status></entry>
<entry path="src"><wc-status item="normal" revision="2" props="none"></wc-status></entry>
<entry path="src/app.txt"><wc-status item="modified" revision="2" props="none"></wc-status></entry>
<entry path="util-link.txt"><wc-status item="normal" revision="2" file-external="true" props="none"></wc-status></entry>
<entry path="vendor"><wc-status item="external" props="none"></wc-status></entry>
<entry path="vendor/shared"><wc-status item="normal" revision="2" props="none"></wc-status></entry>
<entry path="vendor/shared/util.txt"><wc-status item="modified" revision="2" props="none"></wc-status></entry>
</target>
</status>`;

const ROOT = nodePath.resolve("/wc");

function toPosix(relativePath: string): string {
    return relativePath.replace(/\\/g, "/");
}

function parseReal(): SvnStatusEntry[] {
    return parseStatusXml(REAL_STATUS_XML, ROOT);
}

function byPath(entries: readonly SvnStatusEntry[], relativePath: string): SvnStatusEntry {
    const entry = entries.find((candidate) => toPosix(candidate.relativePath) === relativePath);
    assert.ok(entry, `missing status entry ${relativePath}`);
    return entry;
}

/** Fake filesystem: what exists on disk in the captured working copy. */
function fakeStat(onDisk: Record<string, SvnNodeKind>) {
    const kinds = new Map(
        Object.entries(onDisk).map(([relativePath, kind]) => [nodePath.join(ROOT, relativePath), kind])
    );
    const statted: string[] = [];
    const statKind = async (absolutePath: string) => {
        statted.push(toPosix(nodePath.relative(ROOT, absolutePath)));
        return kinds.get(absolutePath);
    };
    return { statKind, statted };
}

test("parseStatusXml reads the props column of real svn output", () => {
    const entries = parseReal();

    assert.equal(byPath(entries, "docs").propStatus, "modified");
    assert.equal(byPath(entries, "docs").wcStatus, "normal");
    assert.equal(byPath(entries, "src/app.txt").propStatus, "none");
    // Real `svn status` never reports node kinds.
    assert.ok(entries.every((entry) => entry.kind === "unknown"));
});

test("property-only changes count as modified local changes", () => {
    const docs = byPath(parseReal(), "docs");

    assert.equal(hasPropertyChanges(docs), true);
    assert.equal(getEffectiveWcStatus(docs), "modified");
    assert.equal(isLocalChange(docs), true);
    assert.equal(getEffectiveWcStatus({ wcStatus: "normal", propStatus: "conflicted" }), "conflicted");
    assert.equal(getEffectiveWcStatus({ wcStatus: "added", propStatus: "modified" }), "added");
});

test("external containers are hidden but changes inside externals are kept", () => {
    const partitioned = partitionStatusEntries(parseReal(), false);
    const changes = partitioned.changeStatuses.map((entry) => toPosix(entry.relativePath));

    assert.deepEqual(changes, [
        "docs",
        "newdir",
        "newdir/b.txt",
        "olddir",
        "olddir/a.txt",
        "src/app.txt",
        "vendor/shared/util.txt",
    ]);
    assert.ok(!changes.includes("vendor"), "external container must not be a change");
    assert.ok(!changes.includes("util-link.txt"), "unchanged file external must not be a change");
    assert.deepEqual(
        partitioned.unversionedStatuses.map((entry) => toPosix(entry.relativePath)),
        ["scratch"]
    );
});

test("resolveStatusKinds identifies folders, including deleted ones", async () => {
    const { statKind, statted } = fakeStat({
        docs: "dir",
        newdir: "dir",
        "newdir/b.txt": "file",
        scratch: "dir",
        "src/app.txt": "file",
        "vendor/shared/util.txt": "file",
    });

    const entries = await resolveStatusKinds(parseReal(), statKind);
    const kindOf = (relativePath: string) => byPath(entries, relativePath).kind;

    assert.equal(kindOf("docs"), "dir");
    assert.equal(kindOf("newdir"), "dir");
    assert.equal(kindOf("scratch"), "dir");
    assert.equal(kindOf("olddir"), "dir", "deleted folder with deleted children");
    assert.equal(kindOf("olddir/a.txt"), "file", "deleted file is gone from disk");
    assert.equal(kindOf("newdir/b.txt"), "file");
    assert.equal(kindOf("src/app.txt"), "file");

    // Unchanged entries and the external container are never looked up.
    assert.equal(kindOf("readme.txt"), "unknown");
    assert.equal(kindOf("vendor"), "unknown");
    assert.ok(!statted.includes("readme.txt"));
    assert.ok(!statted.includes("vendor"));
    assert.ok(!statted.includes("olddir"), "deleted folder is identified without touching disk");
});

test("resolveStatusKinds treats a missing folder with missing children as a folder", async () => {
    const xml = `<status><target path=".">
<entry path="src"><wc-status item="missing" props="none"></wc-status></entry>
<entry path="src/app.txt"><wc-status item="missing" props="none"></wc-status></entry>
</target></status>`;
    const { statKind } = fakeStat({});

    const entries = await resolveStatusKinds(parseStatusXml(xml, ROOT), statKind);

    assert.equal(byPath(entries, "src").kind, "dir");
    assert.equal(byPath(entries, "src/app.txt").kind, "file");
});

test("commit picker shows property-only changes as modified", () => {
    const i18n = {
        formatSvnStatus: (status: string | undefined) => status ?? "",
        formatNodeKind: (kind: string | undefined) => kind ?? "",
    };
    const docs = { ...byPath(parseReal(), "docs"), kind: "dir" as const };

    const [item] = buildCommitQuickPickItems(i18n, [docs]);

    assert.equal(item.description, "modified");
    assert.equal(item.detail, "dir");
});
